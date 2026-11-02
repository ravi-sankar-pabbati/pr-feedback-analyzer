import type { schema } from "../db";

export type JobRow = typeof schema.jobs.$inferSelect;
export type JobStatus = JobRow["status"];
export type JobType = JobRow["type"];
export type StopKind = "pause" | "cancel";
export type LogLevel = "info" | "warn" | "error";

/** Thrown inside a handler (via ctx.throwIfStopped / ctx.commit) when the user asked to pause or cancel. */
export class JobStopSignal extends Error {
  constructor(public readonly kind: StopKind) {
    super(`job ${kind} requested`);
    this.name = "JobStopSignal";
  }
}

/** Thrown by a handler to wait until a time (e.g. GitHub rate-limit reset); the runner resumes it automatically. */
export class JobPauseUntil extends Error {
  constructor(
    public readonly until: Date,
    public readonly reason: string,
  ) {
    super(reason);
    this.name = "JobPauseUntil";
  }
}

export interface JobContext {
  readonly jobId: number;
  readonly projectId: number | null;
  readonly payload: Record<string, unknown>;
  /** State saved by the previous run of this job (null on the first run). */
  readonly checkpoint: Record<string, unknown> | null;
  /** Throttled progress update; also feeds the ETA estimate. */
  reportProgress(current: number, total?: number): void;
  log(level: LogLevel, message: string): void;
  /** Merge structured detail (e.g. per-stage status) into the job summary; shown live in the UI. */
  setDetails(patch: Record<string, unknown>): void;
  /** Persist resumable state, then throw JobStopSignal if the user requested pause/cancel. Call between units of work. */
  commit(state: Record<string, unknown>): void;
  stopRequested(): StopKind | null;
  throwIfStopped(): void;
  /** Persist state and pause until `until`; the runner re-queues the job when the time passes. */
  pauseUntil(until: Date, reason: string, state?: Record<string, unknown>): never;
  /** Record a skipped item; failures are logged and counted, not fatal. */
  recordFailure(label: string, err: unknown): void;
}

export type JobHandler = (ctx: JobContext) => Promise<void>;
