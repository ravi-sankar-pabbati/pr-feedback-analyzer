import { getDb, type Db } from "../db";
import { logger, redact } from "../logger";
import { EtaEstimator } from "./eta";
import { getHandler } from "./registry";
import * as repo from "./repo";
import type { Clock } from "./repo";
import {
  JobPauseUntil,
  JobStopSignal,
  type JobContext,
  type JobRow,
  type LogLevel,
  type StopKind,
} from "./types";

export interface RunnerOptions {
  /** Max jobs running at once across all projects (a project never runs two at once). */
  concurrency?: number;
  pollMs?: number;
  heartbeatMs?: number;
  /** Running jobs with no heartbeat for this long are considered orphaned. */
  staleMs?: number;
  progressThrottleMs?: number;
  now?: Clock;
}

export class JobRunner {
  private readonly running = new Map<number, Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private readonly o: Required<RunnerOptions>;

  constructor(
    private readonly db: Db = getDb(),
    options: RunnerOptions = {},
  ) {
    this.o = {
      concurrency: options.concurrency ?? Number(process.env.JOB_CONCURRENCY ?? 2),
      pollMs: options.pollMs ?? 1000,
      heartbeatMs: options.heartbeatMs ?? 5000,
      staleMs: options.staleMs ?? 30_000,
      progressThrottleMs: options.progressThrottleMs ?? 250,
      now: options.now ?? (() => new Date()),
    };
  }

  /** Start polling. Jobs left `running` by a previous process are re-queued first (single-worker assumption). */
  start(): void {
    const recovered = repo.requeueOrphaned(this.db, this.o.now);
    if (recovered.length) logger.warn(`Re-queued ${recovered.length} orphaned job(s): ${recovered.join(", ")}`);
    this.tick();
    this.timer = setInterval(() => this.tick(), this.o.pollMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.idle();
  }

  /** Resolves when every currently running job has settled. */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running.values()]);
  }

  /** One scheduling pass: recover stale jobs, auto-resume due ones, claim work up to the concurrency limit. */
  tick(): void {
    try {
      repo.requeueOrphaned(this.db, this.o.now, this.o.staleMs);
      repo.resumeDue(this.db, this.o.now);
      while (this.running.size < this.o.concurrency) {
        const job = repo.claimNext(this.db, this.o.now);
        if (!job) break;
        const p = this.execute(job).finally(() => this.running.delete(job.id));
        this.running.set(job.id, p);
      }
    } catch (err) {
      logger.error("Job scheduler error:", err);
    }
  }

  private async execute(job: JobRow): Promise<void> {
    const { db } = this;
    const now = this.o.now;
    const handler = getHandler(job.type);
    const hb = setInterval(() => repo.heartbeat(job.id, db, now), this.o.heartbeatMs);
    hb.unref();
    try {
      if (!handler) throw new Error(`No handler registered for job type "${job.type}".`);
      repo.appendLog(job.id, "info", job.checkpoint ? "Resuming from checkpoint." : "Job started.", db, now);
      await handler(this.makeContext(job));
      repo.finishDone(job.id, db, now);
      repo.appendLog(job.id, "info", "Job finished.", db, now);
    } catch (err) {
      this.settle(job.id, err);
    } finally {
      clearInterval(hb);
    }
  }

  private settle(jobId: number, err: unknown): void {
    const { db } = this;
    const now = this.o.now;
    if (err instanceof JobStopSignal) {
      if (err.kind === "cancel") {
        repo.finishCancelled(jobId, db, now);
        repo.appendLog(jobId, "info", "Job cancelled.", db, now);
      } else {
        repo.finishPaused(jobId, null, db, now);
        repo.appendLog(jobId, "info", "Job paused. Resume to continue from the last checkpoint.", db, now);
      }
    } else if (err instanceof JobPauseUntil) {
      repo.finishPaused(jobId, err.until, db, now);
      repo.appendLog(jobId, "warn", `${err.reason} Resuming automatically at ${err.until.toISOString()}.`, db, now);
    } else {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Job ${jobId} failed:`, err);
      repo.finishFailed(jobId, message, db, now);
      repo.appendLog(jobId, "error", `Job failed: ${redact(message)}`, db, now);
    }
  }

  private makeContext(job: JobRow): JobContext {
    const { db } = this;
    const now = this.o.now;
    const eta = new EtaEstimator();
    let failed = 0;
    let details: Record<string, unknown> = ((job.summary ?? {}) as { details?: Record<string, unknown> }).details ?? {};
    let lastWrite = 0;
    let latest = { current: job.progressCurrent, total: job.progressTotal };

    let trailing: NodeJS.Timeout | null = null;
    const writeProgress = (force: boolean) => {
      const t = now().getTime();
      const wait = this.o.progressThrottleMs - (t - lastWrite);
      if (!force && wait > 0) {
        // Defer rather than drop, so the last update inside the throttle window is still persisted
        // (otherwise a long step, like an LLM call, would leave the bar showing a stale value).
        if (!trailing) {
          trailing = setTimeout(() => {
            trailing = null;
            writeProgress(true);
          }, wait);
          trailing.unref();
        }
        return;
      }
      if (trailing) {
        clearTimeout(trailing);
        trailing = null;
      }
      lastWrite = t;
      repo.saveProgress(
        job.id,
        latest.current,
        latest.total,
        { etaSeconds: eta.etaSeconds(latest.current, latest.total), itemsPerSecond: eta.itemsPerSecond(), failedItems: failed, details },
        db,
      );
    };

    const stopRequested = (): StopKind | null => repo.readStopRequest(job.id, db);
    const throwIfStopped = () => {
      const kind = stopRequested();
      if (kind) {
        writeProgress(true);
        throw new JobStopSignal(kind);
      }
    };

    return {
      jobId: job.id,
      projectId: job.projectId,
      payload: job.payload ?? {},
      checkpoint: job.checkpoint ?? null,
      reportProgress: (current, total) => {
        latest = { current, total: total ?? latest.total };
        eta.sample(current, now().getTime());
        writeProgress(false);
      },
      log: (level: LogLevel, message: string) => repo.appendLog(job.id, level, message, db, now),
      setDetails: (patch) => {
        details = { ...details, ...patch };
        writeProgress(true);
      },
      commit: (state) => {
        repo.saveCheckpoint(job.id, state, db, now);
        throwIfStopped();
      },
      stopRequested,
      throwIfStopped,
      pauseUntil: (until, reason, state) => {
        if (state) repo.saveCheckpoint(job.id, state, db, now);
        writeProgress(true);
        throw new JobPauseUntil(until, reason);
      },
      recordFailure: (label, err) => {
        failed += 1;
        repo.appendLog(job.id, "warn", `Skipped ${label}: ${err instanceof Error ? err.message : String(err)}`, db, now);
        writeProgress(true);
      },
    };
  }
}
