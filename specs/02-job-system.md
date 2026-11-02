# 02 Job system: worker, queue, SSE

**PRD:** D3, D4, Section 7 (background jobs, realtime), Resilience NFR
**Depends on:** 01

## Goal
Persisted, resumable background jobs with live progress, so every later pipeline step is just a job handler.

## Tasks
1. Worker entrypoint (`worker/index.ts`) polling the `jobs` table; claims a `queued` job atomically (single UPDATE ... WHERE status='queued'); one job per project at a time, configurable concurrency overall.
2. Handler registry: `registerJob(type, handler)`. Handler signature gets a context with `payload`, `reportProgress(current, total)`, `log(level, msg)`, `checkpoint(state)`, `shouldStop()` (cooperative pause/cancel).
3. States: `queued | running | paused | failed | done | cancelled`. Add `paused_until` (for rate-limit waits) and `checkpoint` (JSON) to jobs so a job resumes from persisted state.
4. Control API: create job, pause, resume, cancel, retry. Pause/cancel are flags the handler observes between units of work.
5. Crash recovery: on worker start, jobs left `running` are re-queued from their checkpoint (heartbeat column to detect dead workers).
6. Per-item failures are logged and skipped, counted in the job summary, not fatal (NFR resilience).
7. SSE route handler `GET /api/jobs/:id/events` (and a project-level stream) streaming status, progress, ETA, and new log lines; `Last-Event-ID` support so reconnect after refresh catches up.
8. ETA calculation from a moving average of item throughput.
9. Small client hook `useJob(jobId)` that subscribes to SSE and exposes state.

## Acceptance criteria
- A demo job (sleeps in steps) shows live progress in a test page, survives a browser refresh (acceptance #10), and can be paused, resumed, and cancelled.
- Killing the worker mid-job and restarting it resumes from the checkpoint with no duplicated work.
- Resuming after `paused_until` happens automatically without user action.
- Unit tests for claim atomicity, pause/resume, crash recovery.

## Out of scope
Real job handlers (specs 03, 08, 10, 11).
