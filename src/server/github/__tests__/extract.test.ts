import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { schema } from "../../db";
import { memoryDb } from "../../__tests__/helpers";
import { createExtractHandler, type ExtractPayload } from "../../jobs/handlers/extract";
import { clearHandlers, registerJob } from "../../jobs/registry";
import * as jobs from "../../jobs/repo";
import { JobRunner } from "../../jobs/runner";
import { GithubClient } from "../client";
import { estimateImport } from "../estimate";
import { getSyncState } from "../store";
import { FakeGithub, fakeClock, makePr } from "./fake-github";

const ref = { owner: "acme", repo: "widgets", url: "https://github.com/acme/widgets" };

function setup(opts: { prs?: number; reviewPerPr?: number; issuePerPr?: number; limit?: number; authenticated?: boolean } = {}) {
  const { db } = memoryDb();
  const clock = fakeClock();
  const fake = new FakeGithub(clock, opts.limit ?? 5000, opts.authenticated ?? false);
  fake.addPrs(opts.prs ?? 0);
  if (opts.reviewPerPr) fake.addComments(opts.reviewPerPr, "review");
  if (opts.issuePerPr) fake.addComments(opts.issuePerPr, "issue");
  const project = db.insert(schema.projects).values({ repoUrl: ref.url, owner: "acme", name: "widgets" }).returning().get();
  const makeClient = () => new GithubClient({ fetchImpl: fake.fetch, now: clock.now, sleep: async () => {} });
  clearHandlers();
  registerJob("extract", createExtractHandler({ db, makeClient, now: clock.now }));
  const runner = new JobRunner(db, { now: clock.now, progressThrottleMs: 0 });
  const run = async (payload: ExtractPayload) => {
    const job = jobs.createJob({ type: "extract", projectId: project.id, payload: payload as never }, db, clock.now);
    runner.tick();
    await runner.idle();
    return jobs.getJob(job.id, db)!;
  };
  const count = (table: "prs" | "comments") =>
    db.select({ n: sql<number>`count(*)` }).from(schema[table]).get()!.n;
  return { db, clock, fake, project, runner, run, count, makeClient };
}

beforeEach(() => clearHandlers());

describe("extract: full import", () => {
  it("imports PRs and both comment types across several pages", async () => {
    const t = setup({ prs: 250, reviewPerPr: 1, issuePerPr: 1 });
    const job = await t.run({ mode: "import" });
    expect(job.status).toBe("done");
    expect(t.count("prs")).toBe(250);
    // PRs, review comments and issue comments share the same numeric id range in the fake: no collisions.
    const byType = t.db.select({ type: schema.comments.type, n: sql<number>`count(*)` }).from(schema.comments).groupBy(schema.comments.type).all();
    expect(Object.fromEntries(byType.map((r) => [r.type, r.n]))).toEqual({ review_comment: 250, issue: 250 });

    // 3 PR pages + 3 review pages + 3 issue pages, no wasted calls
    expect(t.fake.calls).toHaveLength(9);
    const details = (job.summary as { details: { stages: Record<string, { status: string; fetched: number }> } }).details;
    expect(details.stages.prs).toMatchObject({ status: "done", fetched: 250 });
    expect(details.stages.review_comments).toMatchObject({ status: "done", fetched: 250 });
    expect(details.stages.enrich.status).toBe("skipped");
  });

  it("maps PR and comment fields", async () => {
    const t = setup({ prs: 3, reviewPerPr: 3 });
    await t.run({ mode: "import" });
    const pr = t.db.select().from(schema.prs).where(eq(schema.prs.number, 1)).get()!;
    expect(pr).toMatchObject({ author: "alice", authorType: "User", state: "merged", baseBranch: "main", labels: ["bug"], additions: null });
    const bot = t.db.select().from(schema.prs).where(eq(schema.prs.number, 3)).get()!;
    expect(bot.state).toBe("open");
    const c = t.db.select().from(schema.comments).where(eq(schema.comments.author, "review-bot[bot]")).all()[0];
    expect(c).toMatchObject({ authorType: "Bot", type: "review_comment", path: "src/a.ts", line: 10 });
    expect(c.diffHunk).toContain("@@");
  });

  it("is idempotent: re-running creates zero duplicates", async () => {
    const t = setup({ prs: 120, reviewPerPr: 2, issuePerPr: 1 });
    await t.run({ mode: "import" });
    const before = { prs: t.count("prs"), comments: t.count("comments") };
    const again = await t.run({ mode: "import" });
    expect(again.status).toBe("done");
    expect({ prs: t.count("prs"), comments: t.count("comments") }).toEqual(before);
  });

  it("applies maxPrs and skips comments from PRs outside the scope", async () => {
    const t = setup({ prs: 250, reviewPerPr: 1 });
    const job = await t.run({ mode: "import", filters: { maxPrs: 120 } });
    expect(job.status).toBe("done");
    expect(t.count("prs")).toBe(120);
    // Newest 120 PRs are #131..#250, and comments are fetched `since` the oldest of them.
    const min = t.db.select({ m: sql<number>`min(number)` }).from(schema.prs).get()!.m;
    expect(min).toBe(131);
    expect(t.count("comments")).toBe(120);
    // Only 2 PR pages needed (not 3): stopped as soon as the cap was reached.
    expect(t.fake.calls.filter((c) => c.includes("/pulls?"))).toHaveLength(2);
  });

  it("applies the date filter", async () => {
    const t = setup({ prs: 50 });
    const since = makePr(41).created_at.slice(0, 10) + "T00:00:00Z";
    await t.run({ mode: "import", filters: { since } });
    const expected = t.fake.prs.filter((p) => p.created_at >= since).map((p) => p.number);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(50); // the filter actually excludes older PRs
    const nums = t.db.select({ n: schema.prs.number }).from(schema.prs).all().map((r) => r.n).sort((a, b) => a - b);
    expect(nums).toEqual(expected.sort((a, b) => a - b));
  });

  it("ignores comments on plain issues", async () => {
    const t = setup({ prs: 3, issuePerPr: 1 });
    t.fake.issuesOnly.push({ id: 99, prNumber: 9999, login: "x", body: "not a PR", created_at: "2025-07-01T00:00:00Z", updated_at: "2025-07-01T00:00:00Z" });
    await t.run({ mode: "import" });
    expect(t.count("comments")).toBe(3);
  });

  it("completes with zero PRs", async () => {
    const t = setup({ prs: 0 });
    const job = await t.run({ mode: "import" });
    expect(job.status).toBe("done");
    expect(t.count("prs")).toBe(0);
  });

  it("fails with a clear message for a missing repo", async () => {
    const t = setup({ prs: 1 });
    t.db.update(schema.projects).set({ name: "missing" }).run();
    const job = await t.run({ mode: "import" });
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/not found or is private/);
  });
});

describe("extract: anonymous quota (A9, A11)", () => {
  it("pauses when the quota runs out, resumes after the reset, and ends up complete with no duplicates", async () => {
    // 9 calls needed, only 4 per window -> 3 windows.
    const t = setup({ prs: 250, reviewPerPr: 1, issuePerPr: 1, limit: 4 });
    const job = jobs.createJob({ type: "extract", projectId: t.project.id, payload: { mode: "import" } }, t.db, t.clock.now);

    t.runner.tick();
    await t.runner.idle();
    let row = jobs.getJob(job.id, t.db)!;
    expect(row.status).toBe("paused");
    expect(row.pausedUntil).toBeTruthy();
    const quotaDetails = (row.summary as { details: { quota: { remaining: number } } }).details.quota;
    expect(quotaDetails.remaining).toBe(0);

    // Too early: still paused, and no further GitHub calls.
    const callsWhilePaused = t.fake.calls.length;
    t.clock.advance(30 * 60_000);
    t.runner.tick();
    await t.runner.idle();
    expect(jobs.getJob(job.id, t.db)?.status).toBe("paused");
    expect(t.fake.calls.length).toBe(callsWhilePaused);

    // Advance past each reset until the job finishes.
    for (let i = 0; i < 5 && jobs.getJob(job.id, t.db)!.status !== "done"; i++) {
      t.clock.advance(3600_000);
      t.runner.tick();
      await t.runner.idle();
    }
    row = jobs.getJob(job.id, t.db)!;
    expect(row.status).toBe("done");
    expect(t.count("prs")).toBe(250);
    expect(t.count("comments")).toBe(500);
    expect(t.fake.calls).toHaveLength(9); // nothing was refetched across pauses
  });
});

describe("extract: incremental sync (A13)", () => {
  it("fetches only the delta; a no-change sync costs one call (anonymous) or none (token) via ETag", async () => {
    const t = setup({ prs: 30, reviewPerPr: 1 });
    await t.run({ mode: "import" });
    expect(getSyncState(t.db, t.project.id)?.lastSyncedAt).toBeTruthy();

    // No-change sync -> first sync stores the ETag (200), the second gets a 304.
    await t.run({ mode: "sync" });
    t.fake.calls.length = 0;
    const idle = await t.run({ mode: "sync" });
    expect(idle.status).toBe("done");
    expect(t.fake.calls).toHaveLength(1); // anonymous 304s still count against the quota (verified on api.github.com)
    expect(t.count("prs")).toBe(30);

    // New activity: one new PR and a new comment on it, plus an update on an old PR.
    t.clock.advance(3600_000);
    const stamp = t.clock.now().toISOString();
    t.fake.prs.push(makePr(31, { created_at: stamp, updated_at: stamp }));
    t.fake.reviewComments.push({ id: 777_777, prNumber: 31, login: "bob", body: "new", created_at: stamp, updated_at: stamp, path: "a.ts", line: 1, diff_hunk: "@@" });
    t.fake.prs[4].updated_at = stamp;
    t.fake.prs[4].title = "renamed";
    t.fake.calls.length = 0;
    const sync = await t.run({ mode: "sync" });
    expect(sync.status).toBe("done");
    expect(t.count("prs")).toBe(31);
    expect(t.count("comments")).toBe(31); // 30 original + 1 new, nothing duplicated
    expect(t.db.select().from(schema.prs).where(eq(schema.prs.number, 5)).get()?.title).toBe("renamed");
    expect(t.fake.calls.length).toBeLessThanOrEqual(3); // PR page + 1 review page + 1 issue page
  });

  it("token mode: 304 responses are free", async () => {
    const t = setup({ prs: 10, reviewPerPr: 1, authenticated: true });
    await t.run({ mode: "import" });
    await t.run({ mode: "sync" });
    t.fake.calls.length = 0;
    await t.run({ mode: "sync" });
    expect(t.fake.calls).toHaveLength(0);
  });

  it("refuses to sync before a first import", async () => {
    const t = setup({ prs: 2 });
    const job = await t.run({ mode: "sync" });
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/full import first/);
  });
});

describe("extract: derived data", () => {
  it("approximates first review from the earliest human non-author comment", async () => {
    const t = setup({ prs: 2 });
    const pr = t.fake.prs[0]; // #1, authored by alice
    const at = (min: number) => new Date(new Date(pr.created_at).getTime() + min * 60_000).toISOString();
    const add = (id: number, login: string, type: string, min: number) =>
      t.fake.reviewComments.push({ id, prNumber: 1, login, type, body: "x", created_at: at(min), updated_at: at(min) });
    add(1, "review-bot[bot]", "Bot", 1); // bots ignored
    add(2, "alice", "User", 2); // author ignored
    add(3, "bob", "User", 30); // first human review
    add(4, "carol", "User", 60);
    await t.run({ mode: "import" });
    expect(t.db.select().from(schema.prs).where(eq(schema.prs.number, 1)).get()?.firstReviewAt).toBe(at(30));
    expect(t.db.select().from(schema.prs).where(eq(schema.prs.number, 2)).get()?.firstReviewAt).toBeNull();
  });
});

describe("extract: enrichment (A12)", () => {
  it("fetches PR size and reviews, and counts reviews as first-review activity", async () => {
    const t = setup({ prs: 4 });
    const pr = t.fake.prs[1]; // #2
    t.fake.reviews.push({ id: 5, prNumber: 2, login: "dana", state: "CHANGES_REQUESTED", submitted_at: new Date(new Date(pr.created_at).getTime() + 5 * 60_000).toISOString() });
    t.fake.reviews.push({ id: 6, prNumber: 2, login: "dana", state: "PENDING", submitted_at: pr.created_at });
    const job = await t.run({ mode: "import", enrich: true });
    expect(job.status).toBe("done");

    const row = t.db.select().from(schema.prs).where(eq(schema.prs.number, 2)).get()!;
    expect(row).toMatchObject({ additions: 4, deletions: 2, changedFiles: 3 });
    const review = t.db.select().from(schema.comments).where(eq(schema.comments.type, "review")).all();
    expect(review).toHaveLength(1); // PENDING review skipped
    expect(review[0]).toMatchObject({ reviewState: "CHANGES_REQUESTED", author: "dana" });
    expect(row.firstReviewAt).toBe(review[0].createdAt);
    expect(t.db.select().from(schema.projects).get()?.isEnriched).toBe(1);
    // 2 calls per PR
    expect(t.fake.calls.filter((c) => /pulls\/\d+/.test(c))).toHaveLength(8);
  });

  it("resumes enrichment across a quota pause without redoing finished PRs", async () => {
    const t = setup({ prs: 4, limit: 6 }); // list(1)+review(1)+issue(1)=3, leaves 3 -> 1 PR (2 calls) then pause
    const job = jobs.createJob({ type: "extract", projectId: t.project.id, payload: { mode: "import", enrich: true } }, t.db, t.clock.now);
    t.runner.tick();
    await t.runner.idle();
    expect(jobs.getJob(job.id, t.db)?.status).toBe("paused");
    const enrichedSoFar = t.db.select({ n: sql<number>`count(*)` }).from(schema.prs).where(sql`additions IS NOT NULL`).get()!.n;
    expect(enrichedSoFar).toBeGreaterThan(0);
    expect(enrichedSoFar).toBeLessThan(4);

    for (let i = 0; i < 5 && jobs.getJob(job.id, t.db)!.status !== "done"; i++) {
      t.clock.advance(3600_000);
      t.runner.tick();
      await t.runner.idle();
    }
    expect(jobs.getJob(job.id, t.db)?.status).toBe("done");
    expect(t.db.select({ n: sql<number>`count(*)` }).from(schema.prs).where(sql`additions IS NOT NULL`).get()!.n).toBe(4);
    const detailCalls = t.fake.calls.filter((c) => /pulls\/\d+$/.test(c.split("?")[0]));
    expect(detailCalls).toHaveLength(4); // each PR's detail fetched exactly once
  });
});

describe("estimateImport (A10)", () => {
  it("predicts the call count closely and reports quota/time", async () => {
    const t = setup({ prs: 250, reviewPerPr: 2, issuePerPr: 1 });
    const client = t.makeClient();
    const est = await estimateImport(client, ref, {}, false, t.clock.now());
    expect(est.prsInScope).toBe(250);
    expect(est.reviewComments).toBe(500);
    expect(est.calls).toMatchObject({ prs: 3, reviewComments: 5, issueComments: 3, enrichment: 0 });
    expect(est.quota).toMatchObject({ limit: 5000, remaining: expect.any(Number), authenticated: false });
    expect(est.estimatedSeconds).toBeGreaterThan(0);

    t.fake.calls.length = 0;
    await t.run({ mode: "import" });
    expect(Math.abs(t.fake.calls.length - est.totalCalls)).toBeLessThanOrEqual(2);
  });

  it("scopes the estimate by maxPrs and adds waiting time when the quota is too small", async () => {
    const t = setup({ prs: 250, reviewPerPr: 1, limit: 4 });
    const client = t.makeClient();
    const small = await estimateImport(client, ref, { maxPrs: 100 }, false, t.clock.now());
    expect(small.prsInScope).toBe(100);
    expect(small.scopeStart).toBe(makePr(151).created_at); // 100th newest of 250
    expect(small.reviewComments).toBe(100); // only comments since the scope start

    const full = await estimateImport(t.makeClient(), ref, {}, true, t.clock.now());
    expect(full.calls.enrichment).toBe(500);
    expect(full.waitSeconds).toBeGreaterThan(3600); // far more calls than a 4-request window
  });

  it("does not let search headers corrupt the core quota", async () => {
    const t = setup({ prs: 10, limit: 60 });
    const client = t.makeClient();
    await estimateImport(client, ref, { maxPrs: 5 }, false, t.clock.now());
    expect(client.tracker.get().limit).toBe(60);
  });
});
