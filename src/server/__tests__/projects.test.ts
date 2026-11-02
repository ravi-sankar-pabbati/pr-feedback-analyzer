import { describe, expect, it } from "vitest";
import { schema } from "../db";
import { createJob } from "../jobs/repo";
import { computePipeline } from "../pipeline";
import { getProjectOverview, listProjects, startImport } from "../projects";
import { memoryDb } from "./helpers";

function seed() {
  const { db } = memoryDb();
  const a = db.insert(schema.projects).values({ repoUrl: "https://github.com/a/a", owner: "a", name: "a" }).returning().get();
  const b = db.insert(schema.projects).values({ repoUrl: "https://github.com/b/b", owner: "b", name: "b" }).returning().get();
  // Project A: 3 PRs, 2 comments. Project B: 1 PR, 0 comments. Ids chosen to differ from project ids.
  const pr = (id: number, projectId: number, number: number) =>
    db.insert(schema.prs).values({ id, projectId, number }).run();
  pr(900, a.id, 1);
  pr(901, a.id, 2);
  pr(902, a.id, 3);
  pr(903, b.id, 1);
  const c = (githubId: number) =>
    db.insert(schema.comments).values({ githubId, projectId: a.id, prId: 900, type: "issue" }).run();
  c(1);
  c(2);
  return { db, a, b };
}

describe("listProjects", () => {
  it("counts PRs, comments, last sync and import status per project (not across projects)", () => {
    const { db, a, b } = seed();
    db.insert(schema.syncState).values({ projectId: a.id, lastSyncedAt: "2026-01-01T00:00:00Z" }).run();
    const job = createJob({ type: "extract", projectId: a.id }, db);
    db.update(schema.jobs).set({ status: "done" }).run();
    createJob({ type: "extract", projectId: b.id }, db);

    const rows = Object.fromEntries(listProjects(db).map((r) => [r.id, r]));
    expect(rows[a.id]).toMatchObject({ prCount: 3, commentCount: 2, lastSyncedAt: "2026-01-01T00:00:00Z", importStatus: "done" });
    expect(rows[b.id]).toMatchObject({ prCount: 1, commentCount: 0, lastSyncedAt: null, importStatus: "queued" });
    expect(job.projectId).toBe(a.id);
  });
});

describe("getProjectOverview / startImport", () => {
  it("combines stats, latest import job, and pipeline state", () => {
    const { db, a } = seed();
    const o = getProjectOverview(a.id, db);
    expect(o).toMatchObject({ prCount: 3, commentCount: 2, importJob: null });
    expect(o.pipeline[0]).toMatchObject({ key: "import", status: "done" });
    expect(o.pipeline[1]).toMatchObject({ key: "filter", status: "ready" });
    expect(o.pipeline[2].status).toBe("locked"); // taxonomy waits for the filter step
  });

  it("rejects a second import while one is active, and picks sync after a first sync", () => {
    const { db, a } = seed();
    const first = startImport(a.id, { filters: {}, enrich: false }, db);
    expect((first.payload as { mode: string }).mode).toBe("import");
    expect(() => startImport(a.id, { filters: {}, enrich: false }, db)).toThrow(/already queued/);

    db.update(schema.jobs).set({ status: "done" }).run();
    db.insert(schema.syncState).values({ projectId: a.id, lastSyncedAt: "2026-01-01T00:00:00Z" }).run();
    const next = startImport(a.id, { filters: {}, enrich: false }, db);
    expect((next.payload as { mode: string }).mode).toBe("sync");
    const forced = (() => {
      db.update(schema.jobs).set({ status: "done" }).run();
      return startImport(a.id, { filters: {}, enrich: false, mode: "import" }, db);
    })();
    expect((forced.payload as { mode: string }).mode).toBe("import");
  });
});

describe("computePipeline", () => {
  it("maps import job states and locks later steps until data exists", () => {
    const status = (job: Parameters<typeof computePipeline>[0]["extractJob"], prCount = 0) =>
      computePipeline({ prCount, extractJob: job })[0].status;
    expect(status(null)).toBe("ready");
    expect(status({ status: "queued", error: null })).toBe("running");
    expect(status({ status: "paused", error: null }, 5)).toBe("paused");
    expect(status({ status: "failed", error: "boom" })).toBe("failed");
    expect(status({ status: "done", error: null }, 10)).toBe("done");
    // A cancelled import is incomplete: stay "ready" (so it can be restarted) rather than unlocking later steps.
    expect(status({ status: "cancelled", error: null }, 10)).toBe("ready");
    expect(computePipeline({ prCount: 10, extractJob: { status: "cancelled", error: null } })[0].detail).toMatch(/10 PRs imported/);

    const locked = computePipeline({ prCount: 0, extractJob: null });
    expect(locked.slice(1).every((s) => s.status === "locked")).toBe(true);
    const failed = computePipeline({ prCount: 0, extractJob: { status: "failed", error: "Repository not found" } });
    expect(failed[0].detail).toBe("Repository not found");
  });
});

describe("computePipeline: filter step", () => {
  const imported = { prCount: 5, extractJob: { status: "done" as const, error: null } };
  const steps = (extra: Parameters<typeof computePipeline>[0]) => computePipeline(extra);

  it("is locked until the import is done, then ready", () => {
    expect(steps({ prCount: 0, extractJob: null })[1].status).toBe("locked");
    expect(steps(imported)[1].status).toBe("ready");
  });
  it("reflects the filter job and completion", () => {
    expect(steps({ ...imported, filterJob: { status: "running", error: null } })[1].status).toBe("running");
    expect(steps({ ...imported, filterJob: { status: "failed", error: "boom" } })[1]).toMatchObject({ status: "failed", detail: "boom" });
    const done = steps({ ...imported, filterStats: { total: 10, filtered: 10 } });
    expect(done[1].status).toBe("done");
    expect(done[2].status).toBe("ready"); // taxonomy unlocks once every comment is filtered
  });
  it("goes back to ready when new comments arrive after filtering", () => {
    const s = steps({ ...imported, filterStats: { total: 12, filtered: 10 } });
    expect(s[1]).toMatchObject({ status: "ready", detail: "2 new comments to filter" });
    expect(s[2].status).toBe("locked");
  });
});

describe("computePipeline: taxonomy step", () => {
  const base = { prCount: 5, extractJob: { status: "done" as const, error: null }, filterStats: { total: 10, filtered: 10 } };
  it("is locked until the filter is done, then ready", () => {
    expect(computePipeline({ ...base, filterStats: { total: 10, filtered: 0 } })[2].status).toBe("locked");
    expect(computePipeline(base)[2]).toMatchObject({ key: "taxonomy", status: "ready" });
  });
  it("follows the discovery job, then proposals, then the lock", () => {
    expect(computePipeline({ ...base, taxonomyJob: { status: "running", error: null } })[2].status).toBe("running");
    expect(computePipeline({ ...base, taxonomyJob: { status: "failed", error: "quota" } })[2]).toMatchObject({ status: "failed", detail: "quota" });
    const proposed = computePipeline({ ...base, taxonomyJob: { status: "done", error: null }, taxonomyState: { categories: 9, locked: false } });
    expect(proposed[2]).toMatchObject({ status: "ready", detail: expect.stringContaining("9 categories proposed") });
    expect(proposed[3].status).toBe("locked"); // classify waits for the lock
    const locked = computePipeline({ ...base, taxonomyState: { categories: 9, locked: true } });
    expect(locked[2].status).toBe("done");
    expect(locked[3]).toMatchObject({ key: "classify", status: "ready" }); // classification unlocks with the taxonomy
  });
});

describe("computePipeline: classify step", () => {
  const base = {
    prCount: 5,
    extractJob: { status: "done" as const, error: null },
    filterStats: { total: 10, filtered: 10 },
    taxonomyState: { categories: 9, locked: true },
  };
  it("waits for the locked taxonomy, then is ready", () => {
    expect(computePipeline({ ...base, taxonomyState: { categories: 9, locked: false } })[3].status).toBe("locked");
    expect(computePipeline(base)[3]).toMatchObject({ key: "classify", status: "ready" });
  });
  it("follows the job, partial progress, completion and staleness", () => {
    expect(computePipeline({ ...base, classifyJob: { status: "running", error: null } })[3].status).toBe("running");
    expect(computePipeline({ ...base, classifyJob: { status: "paused", error: null } })[3].status).toBe("paused");
    expect(computePipeline({ ...base, classifyJob: { status: "failed", error: "quota" } })[3]).toMatchObject({ status: "failed", detail: "quota" });
    const partial = computePipeline({ ...base, classifyState: { eligible: 100, current: 40 } });
    expect(partial[3]).toMatchObject({ status: "ready", detail: "60 comments still need a label" });
    expect(partial[4].status).toBe("locked"); // clustering waits for complete labels
    const done = computePipeline({ ...base, classifyState: { eligible: 100, current: 100 } });
    expect(done[3].status).toBe("done");
    expect(done[4].status).toBe("ready");
    expect(done[5].status).toBe("locked"); // generation waits for clustering
    const stale = { ...base, classifyState: { eligible: 100, current: 100 }, clusterJob: { status: "done" as const, error: null } };
    expect(computePipeline({ ...stale, clusterState: { clusters: 4, stale: false } })[4].status).toBe("done");
    expect(computePipeline({ ...stale, clusterState: { clusters: 4, stale: false } })[5].status).toBe("ready");
    expect(computePipeline({ ...stale, clusterState: { clusters: 4, stale: false }, generateState: { files: 5 } })[5].status).toBe("done");
    expect(computePipeline({ ...stale, clusterState: { clusters: 4, stale: true } })[4]).toMatchObject({ status: "ready", detail: expect.stringContaining("run it again") });
    // a taxonomy edit makes every label stale again: current drops to 0
    expect(computePipeline({ ...base, classifyState: { eligible: 100, current: 0 } })[3].status).toBe("ready");
  });
});
