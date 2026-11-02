import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, runMigrations, schema } from "../../db";
import { memoryDb, tempDbPath } from "../../__tests__/helpers";
import { EtaEstimator } from "../eta";
import { clearHandlers, registerJob } from "../registry";
import * as repo from "../repo";
import { JobRunner } from "../runner";

function fakeClock(startIso = "2026-01-01T00:00:00.000Z") {
  let t = new Date(startIso).getTime();
  return { now: () => new Date(t), advance: (ms: number) => (t += ms) };
}

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const make = (db: ReturnType<typeof memoryDb>["db"], projectId: number | null = null) =>
  repo.createJob({ type: "demo", projectId, payload: { steps: 5 } }, db);

function projectRow(db: ReturnType<typeof memoryDb>["db"], url = "https://github.com/a/b") {
  return db.insert(schema.projects).values({ repoUrl: url }).returning().get().id;
}

beforeEach(() => clearHandlers());

describe("EtaEstimator", () => {
  it("estimates remaining time from throughput", () => {
    const e = new EtaEstimator();
    e.sample(0, 0);
    e.sample(10, 1000); // 10 items/s
    expect(e.itemsPerSecond()).toBeCloseTo(10);
    expect(e.etaSeconds(10, 110)).toBe(10);
    expect(e.etaSeconds(110, 110)).toBeNull();
  });
  it("returns null before enough samples", () => {
    expect(new EtaEstimator().etaSeconds(0, 10)).toBeNull();
  });
});

describe("claiming", () => {
  it("lets exactly one of two connections claim the same job", () => {
    const file = tempDbPath();
    const a = openDatabase(file);
    runMigrations(a.db);
    const b = openDatabase(file);
    repo.createJob({ type: "demo" }, a.db);

    const results = [repo.claimNext(a.db), repo.claimNext(b.db)];
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.find(Boolean)?.status).toBe("running");
  });

  it("never runs two jobs of one project at once", () => {
    const { db } = memoryDb();
    const p = projectRow(db);
    const first = make(db, p);
    const second = make(db, p);
    const other = make(db, null);
    expect(repo.claimNext(db)?.id).toBe(first.id);
    expect(repo.claimNext(db)?.id).toBe(other.id); // skips the blocked project's second job
    expect(repo.claimNext(db)).toBeNull();
    expect(repo.getJob(second.id, db)?.status).toBe("queued");
  });
});

describe("runner", () => {
  it("runs a job to completion with progress and logs", async () => {
    const { db } = memoryDb();
    registerJob("demo", async (ctx) => {
      for (let i = 1; i <= 5; i++) {
        ctx.reportProgress(i, 5);
        ctx.commit({ step: i });
      }
    });
    const job = make(db);
    const runner = new JobRunner(db, { progressThrottleMs: 0 });
    runner.tick();
    await runner.idle();
    const done = repo.getJob(job.id, db)!;
    expect(done.status).toBe("done");
    expect(done.progressCurrent).toBe(5);
    expect(done.finishedAt).toBeTruthy();
    expect(repo.tailLogs(job.id, 10, db).map((l) => l.message)).toEqual(["Job started.", "Job finished."]);
  });

  it("pauses cooperatively, then resumes from the checkpoint without redoing work", async () => {
    const { db } = memoryDb();
    const executed: number[] = [];
    const reachedStep2 = deferred();
    const gate = deferred();
    registerJob("demo", async (ctx) => {
      let step = Number(ctx.checkpoint?.step ?? 0);
      while (step < 5) {
        step += 1;
        executed.push(step);
        if (step === 2 && !ctx.checkpoint) {
          reachedStep2.resolve();
          await gate.promise;
        }
        ctx.commit({ step });
      }
    });
    const job = make(db);
    const runner = new JobRunner(db, { progressThrottleMs: 0 });
    runner.tick();
    await reachedStep2.promise;
    repo.controlJob(job.id, "pause", db);
    expect(repo.getJob(job.id, db)?.stopRequested).toBe("pause");
    gate.resolve();
    await runner.idle();

    let row = repo.getJob(job.id, db)!;
    expect(row.status).toBe("paused");
    expect(row.pausedUntil).toBeNull(); // user pause: no auto-resume
    expect(executed).toEqual([1, 2]);

    runner.tick();
    await runner.idle();
    expect(repo.getJob(job.id, db)?.status).toBe("paused"); // still waiting for the user

    repo.controlJob(job.id, "resume", db);
    runner.tick();
    await runner.idle();
    row = repo.getJob(job.id, db)!;
    expect(row.status).toBe("done");
    expect(executed).toEqual([1, 2, 3, 4, 5]); // 1-2 not repeated
  });

  it("cancels a running job", async () => {
    const { db } = memoryDb();
    const started = deferred();
    const gate = deferred();
    registerJob("demo", async (ctx) => {
      started.resolve();
      await gate.promise;
      ctx.throwIfStopped();
    });
    const job = make(db);
    const runner = new JobRunner(db);
    runner.tick();
    await started.promise;
    repo.controlJob(job.id, "cancel", db);
    gate.resolve();
    await runner.idle();
    expect(repo.getJob(job.id, db)?.status).toBe("cancelled");
  });

  it("cancels queued and paused jobs immediately, and rejects invalid transitions", () => {
    const { db } = memoryDb();
    const q = make(db);
    expect(repo.controlJob(q.id, "cancel", db).status).toBe("cancelled");
    expect(() => repo.controlJob(q.id, "pause", db)).toThrow(/Cannot pause/);
    const p = make(db);
    repo.controlJob(p.id, "pause", db);
    expect(repo.getJob(p.id, db)?.status).toBe("paused");
    expect(repo.controlJob(p.id, "cancel", db).status).toBe("cancelled");
  });

  it("auto-resumes after pauseUntil without user action", async () => {
    const { db } = memoryDb();
    const clock = fakeClock();
    let runs = 0;
    registerJob("demo", async (ctx) => {
      runs += 1;
      if (!ctx.checkpoint?.waited) {
        ctx.pauseUntil(new Date(clock.now().getTime() + 60_000), "Rate limit reached.", { waited: true });
      }
    });
    const job = make(db);
    const runner = new JobRunner(db, { now: clock.now });
    runner.tick();
    await runner.idle();
    let row = repo.getJob(job.id, db)!;
    expect(row.status).toBe("paused");
    expect(row.pausedUntil).toBe("2026-01-01T00:01:00.000Z");

    clock.advance(30_000);
    runner.tick();
    await runner.idle();
    expect(repo.getJob(job.id, db)?.status).toBe("paused"); // too early

    clock.advance(31_000);
    runner.tick();
    await runner.idle();
    row = repo.getJob(job.id, db)!;
    expect(row.status).toBe("done");
    expect(runs).toBe(2);
  });

  it("recovers a job orphaned by a crashed worker from its checkpoint", async () => {
    const { db } = memoryDb();
    // Simulate a worker that died mid-job: row left as running with a checkpoint.
    const job = make(db);
    repo.claimNext(db);
    repo.saveCheckpoint(job.id, { step: 3 }, db);

    const seen: number[] = [];
    registerJob("demo", async (ctx) => {
      seen.push(Number(ctx.checkpoint?.step));
    });
    const runner = new JobRunner(db);
    runner.start(); // startup recovery re-queues, then ticks
    await runner.stop();
    expect(seen).toEqual([3]);
    expect(repo.getJob(job.id, db)?.status).toBe("done");
    expect(repo.tailLogs(job.id, 10, db).some((l) => /re-queued/.test(l.message))).toBe(true);
  });

  it("re-queues running jobs whose heartbeat went stale", () => {
    const { db } = memoryDb();
    const clock = fakeClock();
    const job = make(db);
    repo.claimNext(db, clock.now);
    clock.advance(10_000);
    expect(repo.requeueOrphaned(db, clock.now, 30_000)).toEqual([]);
    clock.advance(30_000);
    expect(repo.requeueOrphaned(db, clock.now, 30_000)).toEqual([job.id]);
    expect(repo.getJob(job.id, db)?.status).toBe("queued");
  });

  it("logs and counts per-item failures without failing the job", async () => {
    const { db } = memoryDb();
    registerJob("demo", async (ctx) => {
      ctx.recordFailure("PR #7", new Error("boom"));
      ctx.recordFailure("PR #9", new Error("bang"));
    });
    const job = make(db);
    const runner = new JobRunner(db);
    runner.tick();
    await runner.idle();
    const row = repo.getJob(job.id, db)!;
    expect(row.status).toBe("done");
    expect((row.summary as { failedItems: number }).failedItems).toBe(2);
    expect(repo.tailLogs(job.id, 10, db).filter((l) => l.level === "warn")).toHaveLength(2);
  });

  it("marks a throwing job failed (with redacted error) and can retry it", async () => {
    const { db } = memoryDb();
    let attempt = 0;
    registerJob("demo", async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("exploded with ghp_abcdefghij1234567890");
    });
    const job = make(db);
    const runner = new JobRunner(db);
    runner.tick();
    await runner.idle();
    const failed = repo.getJob(job.id, db)!;
    expect(failed.status).toBe("failed");
    expect(failed.error).not.toContain("ghp_abcdefghij");

    repo.controlJob(job.id, "retry", db);
    runner.tick();
    await runner.idle();
    expect(repo.getJob(job.id, db)?.status).toBe("done");
  });

  it("fails jobs with no registered handler", async () => {
    const { db } = memoryDb();
    const job = make(db);
    const runner = new JobRunner(db);
    runner.tick();
    await runner.idle();
    expect(repo.getJob(job.id, db)?.error).toMatch(/No handler/);
  });

  it("respects the concurrency limit", async () => {
    const { db } = memoryDb();
    const gate = deferred();
    let active = 0;
    let peak = 0;
    registerJob("demo", async () => {
      active += 1;
      peak = Math.max(peak, active);
      await gate.promise;
      active -= 1;
    });
    for (let i = 0; i < 4; i++) make(db);
    const runner = new JobRunner(db, { concurrency: 2 });
    runner.tick();
    expect(peak).toBe(2);
    gate.resolve();
    await runner.idle();
    runner.tick();
    await runner.idle();
    runner.tick();
    await runner.idle();
    expect(repo.listJobs({ statuses: ["done"] }, db)).toHaveLength(4);
  });
});

describe("progress throttling", () => {
  it("persists the last update inside the throttle window instead of dropping it", async () => {
    const { db } = memoryDb();
    const proceed = deferred();
    const reported = deferred();
    registerJob("demo", async (ctx) => {
      ctx.reportProgress(1, 3); // written immediately
      ctx.reportProgress(2, 3); // inside the throttle window: must be deferred, not lost
      reported.resolve();
      await proceed.promise; // a long step with no further progress calls
    });
    const job = make(db);
    const runner = new JobRunner(db, { progressThrottleMs: 40 });
    runner.tick();
    await reported.promise;
    expect(repo.getJob(job.id, db)?.progressCurrent).toBe(1);
    await new Promise((r) => setTimeout(r, 120));
    expect(repo.getJob(job.id, db)?.progressCurrent).toBe(2); // the trailing write landed while the handler was still blocked
    proceed.resolve();
    await runner.idle();
  });
});
