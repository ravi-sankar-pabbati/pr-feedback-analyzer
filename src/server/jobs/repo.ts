import { and, asc, desc, eq, gt, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "../db";
import { ApiError } from "../errors";
import { redact } from "../logger";
import type { JobRow, JobType, LogLevel, StopKind } from "./types";

const { jobs, jobLogs } = schema;

export type Clock = () => Date;
const systemClock: Clock = () => new Date();
const iso = (d: Date) => d.toISOString();

export const ACTIVE_STATUSES = ["queued", "running", "paused"] as const;

export interface CreateJobInput {
  type: JobType;
  projectId?: number | null;
  payload?: Record<string, unknown>;
}

export function createJob(input: CreateJobInput, db: Db = getDb(), now: Clock = systemClock): JobRow {
  return db
    .insert(jobs)
    .values({
      type: input.type,
      projectId: input.projectId ?? null,
      payload: input.payload ?? {},
      createdAt: iso(now()),
    })
    .returning()
    .get();
}

export function getJob(id: number, db: Db = getDb()): JobRow | undefined {
  return db.select().from(jobs).where(eq(jobs.id, id)).get();
}

export function listJobs(
  filter: { projectId?: number; statuses?: JobRow["status"][]; limit?: number } = {},
  db: Db = getDb(),
): JobRow[] {
  const conds = [
    filter.projectId !== undefined ? eq(jobs.projectId, filter.projectId) : undefined,
    filter.statuses?.length ? inArray(jobs.status, filter.statuses) : undefined,
  ].filter((c) => c !== undefined);
  return db
    .select()
    .from(jobs)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(jobs.id))
    .limit(filter.limit ?? 50)
    .all();
}

export function appendLog(jobId: number, level: LogLevel, message: string, db: Db = getDb(), now: Clock = systemClock) {
  db.insert(jobLogs).values({ jobId, level, message: redact(message), at: iso(now()) }).run();
}

export function listLogs(jobId: number, afterId: number, limit: number, db: Db = getDb()) {
  return db
    .select()
    .from(jobLogs)
    .where(and(eq(jobLogs.jobId, jobId), gt(jobLogs.id, afterId)))
    .orderBy(asc(jobLogs.id))
    .limit(limit)
    .all();
}

/** The most recent `limit` log lines, oldest first. */
export function tailLogs(jobId: number, limit: number, db: Db = getDb()) {
  return db
    .select()
    .from(jobLogs)
    .where(eq(jobLogs.jobId, jobId))
    .orderBy(desc(jobLogs.id))
    .limit(limit)
    .all()
    .reverse();
}

// --- claiming ---------------------------------------------------------------------

/**
 * Atomically claim the oldest queued job. Only one job per project runs at a time.
 * The IMMEDIATE transaction takes the write lock up front, so two workers can never claim the same row.
 */
export function claimNext(db: Db = getDb(), now: Clock = systemClock): JobRow | null {
  return db.transaction(
    (tx) => {
      const candidate = tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(
            eq(jobs.status, "queued"),
            sql`(${jobs.projectId} IS NULL OR NOT EXISTS (
              SELECT 1 FROM jobs r WHERE r.project_id = ${jobs.projectId} AND r.status = 'running'))`,
          ),
        )
        .orderBy(asc(jobs.id))
        .limit(1)
        .get();
      if (!candidate) return null;
      const ts = iso(now());
      const claimed = tx
        .update(jobs)
        .set({
          status: "running",
          startedAt: sql`COALESCE(${jobs.startedAt}, ${ts})`,
          heartbeatAt: ts,
          pausedUntil: null,
          error: null,
        })
        .where(and(eq(jobs.id, candidate.id), eq(jobs.status, "queued")))
        .returning()
        .get();
      return claimed ?? null;
    },
    { behavior: "immediate" },
  );
}

// --- runner-side updates ----------------------------------------------------------

export function heartbeat(id: number, db: Db = getDb(), now: Clock = systemClock) {
  db.update(jobs).set({ heartbeatAt: iso(now()) }).where(eq(jobs.id, id)).run();
}

export function saveProgress(
  id: number,
  current: number,
  total: number | undefined,
  summaryPatch: Record<string, unknown>,
  db: Db = getDb(),
) {
  const row = getJob(id, db);
  if (!row) return;
  db.update(jobs)
    .set({
      progressCurrent: current,
      ...(total !== undefined ? { progressTotal: total } : {}),
      summary: { ...(row.summary ?? {}), ...summaryPatch },
    })
    .where(eq(jobs.id, id))
    .run();
}

export function saveCheckpoint(id: number, state: Record<string, unknown>, db: Db = getDb(), now: Clock = systemClock) {
  db.update(jobs).set({ checkpoint: state, heartbeatAt: iso(now()) }).where(eq(jobs.id, id)).run();
}

export function readStopRequest(id: number, db: Db = getDb()): StopKind | null {
  return db.select({ s: jobs.stopRequested }).from(jobs).where(eq(jobs.id, id)).get()?.s ?? null;
}

/** Finalize only if the job is still `running`, so a stale worker never overwrites a user action. */
function finalize(id: number, patch: Partial<JobRow>, finished: boolean, db: Db, now: Clock) {
  return db
    .update(jobs)
    .set({ stopRequested: null, ...patch, ...(finished ? { finishedAt: iso(now()) } : {}) })
    .where(and(eq(jobs.id, id), eq(jobs.status, "running")))
    .run();
}

export const finishDone = (id: number, db: Db = getDb(), now: Clock = systemClock) =>
  finalize(id, { status: "done" }, true, db, now);
export const finishFailed = (id: number, error: string, db: Db = getDb(), now: Clock = systemClock) =>
  finalize(id, { status: "failed", error: redact(error) }, true, db, now);
export const finishCancelled = (id: number, db: Db = getDb(), now: Clock = systemClock) =>
  finalize(id, { status: "cancelled" }, true, db, now);
export const finishPaused = (id: number, until: Date | null, db: Db = getDb(), now: Clock = systemClock) =>
  finalize(id, { status: "paused", pausedUntil: until ? iso(until) : null }, false, db, now);

// --- recovery and auto-resume -----------------------------------------------------

/**
 * Re-queue `running` jobs whose worker is gone. With `olderThanMs` omitted every running job is
 * re-queued (used at worker startup: there is a single worker, so anything still "running" is orphaned).
 */
export function requeueOrphaned(db: Db = getDb(), now: Clock = systemClock, olderThanMs?: number): number[] {
  const cutoff = olderThanMs === undefined ? null : iso(new Date(now().getTime() - olderThanMs));
  const stale = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.status, "running"),
        cutoff ? sql`(${jobs.heartbeatAt} IS NULL OR ${jobs.heartbeatAt} < ${cutoff})` : undefined,
      ),
    )
    .all();
  for (const { id } of stale) {
    db.update(jobs).set({ status: "queued", stopRequested: null }).where(and(eq(jobs.id, id), eq(jobs.status, "running"))).run();
    appendLog(id, "warn", "Worker stopped unexpectedly; job re-queued from its last checkpoint.", db, now);
  }
  return stale.map((s) => s.id);
}

/** Re-queue paused jobs whose `paused_until` has passed (e.g. after a rate-limit reset). */
export function resumeDue(db: Db = getDb(), now: Clock = systemClock): number[] {
  const ts = iso(now());
  const due = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.status, "paused"), isNotNull(jobs.pausedUntil), lte(jobs.pausedUntil, ts)))
    .all();
  for (const { id } of due) {
    db.update(jobs).set({ status: "queued", pausedUntil: null }).where(and(eq(jobs.id, id), eq(jobs.status, "paused"))).run();
    appendLog(id, "info", "Wait period over; resuming automatically.", db, now);
  }
  return due.map((d) => d.id);
}

// --- user controls ----------------------------------------------------------------

export type ControlAction = "pause" | "resume" | "cancel" | "retry";

export function controlJob(id: number, action: ControlAction, db: Db = getDb(), now: Clock = systemClock): JobRow {
  return db.transaction(
    (tx) => {
      const job = getJob(id, tx as unknown as Db);
      if (!job) throw new ApiError("job_not_found", "That job no longer exists.", 404);
      const bad = () =>
        new ApiError("invalid_transition", `Cannot ${action} a job that is ${job.status}.`, 409);
      const set = (patch: Partial<JobRow>) =>
        tx.update(jobs).set(patch).where(eq(jobs.id, id)).returning().get();

      switch (action) {
        case "pause":
          if (job.status === "queued") return set({ status: "paused", pausedUntil: null });
          if (job.status === "running") return set({ stopRequested: "pause" });
          throw bad();
        case "cancel":
          if (job.status === "queued" || job.status === "paused")
            return set({ status: "cancelled", pausedUntil: null, finishedAt: iso(now()) });
          if (job.status === "running") return set({ stopRequested: "cancel" });
          throw bad();
        case "resume":
          if (job.status === "paused") return set({ status: "queued", pausedUntil: null, stopRequested: null });
          if (job.status === "running" && job.stopRequested === "pause") return set({ stopRequested: null });
          throw bad();
        case "retry":
          if (job.status === "failed") return set({ status: "queued", error: null, finishedAt: null });
          if (job.status === "cancelled")
            return set({ status: "queued", error: null, finishedAt: null, checkpoint: null, progressCurrent: 0, progressTotal: 0 });
          throw bad();
      }
    },
    { behavior: "immediate" },
  );
}

/** Delete old finished job rows (and their logs via cascade). */
export function pruneFinished(olderThan: Date, db: Db = getDb()): void {
  db.delete(jobs)
    .where(and(inArray(jobs.status, ["done", "failed", "cancelled"]), lt(jobs.finishedAt, iso(olderThan))))
    .run();
}
