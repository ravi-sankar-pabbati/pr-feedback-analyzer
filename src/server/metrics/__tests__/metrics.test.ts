import { describe, expect, it } from "vitest";
import { schema } from "../../db";
import { memoryDb } from "../../__tests__/helpers";
import { normalizeBound, parseFilters, type MetricFilters } from "../filters";
import {
  aiShare,
  areaBreakdown,
  botAuthors,
  categoryBreakdown,
  commentCounts,
  commentTrend,
  dashboard,
  filterOptions,
  prTable,
  velocity,
} from "../queries";
import { durationHistogram, durationStats, hoursBetween, median, percentile } from "../stats";

const DAY = (n: number, hours = 0) => new Date(Date.UTC(2026, 0, n, hours)).toISOString().replace(/\.000Z$/, "Z");

/**
 * Fixture (project 1), all numbers derivable by hand:
 *  PR1 alice  Jan1  merged +10h, first review +2h,  8 lines
 *  PR2 alice  Jan2  merged +50h, first review +6h,  250 lines
 *  PR3 bob    Jan3  closed unmerged +24h
 *  PR4 bob    Jan4  open
 *  PR5 dependabot[bot] (Bot)  Jan5  merged +1h
 *  PR6 carol  Jan6  state closed but no timestamps (bad data)
 */
function seed(opts: { enriched?: boolean } = {}) {
  const { db } = memoryDb();
  const project = db
    .insert(schema.projects)
    .values({ repoUrl: "https://github.com/o/r", owner: "o", name: "r", isEnriched: opts.enriched ? 1 : 0 })
    .returning()
    .get();
  const pid = project.id;
  const pr = (n: number, author: string, type: string, state: "open" | "closed" | "merged", extra: Partial<typeof schema.prs.$inferInsert> = {}) =>
    db.insert(schema.prs).values({ id: 100 + n, projectId: pid, number: n, author, authorType: type, state, createdAt: DAY(n), ...extra }).run();
  pr(1, "alice", "User", "merged", { mergedAt: DAY(1, 10), closedAt: DAY(1, 10), firstReviewAt: DAY(1, 2), additions: 5, deletions: 3, changedFiles: 1 });
  pr(2, "alice", "User", "merged", { mergedAt: DAY(2, 50), closedAt: DAY(2, 50), firstReviewAt: DAY(2, 6), additions: 200, deletions: 50, changedFiles: 4 });
  pr(3, "bob", "User", "closed", { closedAt: DAY(3, 24) });
  pr(4, "bob", "User", "open");
  pr(5, "dependabot[bot]", "Bot", "merged", { mergedAt: DAY(5, 1), closedAt: DAY(5, 1) });
  pr(6, "carol", "User", "closed");

  let gid = 1;
  const comment = (prNumber: number, author: string, type: string, kind: "review_comment" | "issue" | "review", extra: Partial<typeof schema.comments.$inferInsert> = {}) =>
    db
      .insert(schema.comments)
      .values({ githubId: gid++, projectId: pid, prId: 100 + prNumber, type: kind, author, authorType: type, body: "text", createdAt: DAY(prNumber, 3), ...extra })
      .returning()
      .get();

  const c1 = comment(1, "carol", "User", "review_comment", { path: "src/a/x.ts" });
  const c2 = comment(1, "review-bot[bot]", "Bot", "review_comment", { path: "src/a/y.ts" });
  const c3 = comment(1, "carol", "User", "issue"); // marked as noise below
  const c4 = comment(2, "dave", "User", "review_comment", { path: "docs/readme.md" });
  comment(2, "cursor[bot]", "Bot", "review_comment", { path: "src/a/x.ts" });
  // empty review wrappers (from enrichment) must not count as feedback
  comment(1, "carol", "User", "review", { body: "", reviewState: "COMMENTED" });

  const analysis = (c: { id: number }, v: Partial<typeof schema.commentAnalysis.$inferInsert>) =>
    db.insert(schema.commentAnalysis).values({ commentId: c.id, projectId: pid, ...v }).run();
  analysis(c1, { isSubstantive: 1, category: "Error handling" });
  analysis(c2, { isSubstantive: 1, category: "Error handling" });
  analysis(c3, { isSubstantive: 0, noiseRule: "lgtm" });
  analysis(c4, { isSubstantive: 1, category: "Documentation" });
  db.insert(schema.manualLabels).values({ commentId: c4.id, projectId: pid, category: "Style" }).run(); // overrides the LLM label

  const filters = (over: Partial<MetricFilters> = {}): MetricFilters => ({ projectId: pid, excludeBotPrs: true, ...over });
  return { db, pid, filters, comment };
}

describe("stats helpers", () => {
  it("computes percentiles, medians and duration stats", () => {
    expect(percentile([10, 50], 0.5)).toBe(30);
    expect(percentile([10, 50], 0.9)).toBeCloseTo(46);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([])).toBeNull();
    expect(durationStats([])).toBeNull();
    expect(durationStats([10, 50])).toMatchObject({ count: 2, medianHours: 30, meanHours: 30 });
  });
  it("handles missing or reversed timestamps", () => {
    expect(hoursBetween(null, DAY(1))).toBeNull();
    expect(hoursBetween(DAY(2), DAY(1))).toBeNull();
    expect(hoursBetween("garbage", DAY(1))).toBeNull();
    expect(hoursBetween(DAY(1), DAY(1, 6))).toBe(6);
  });
  it("buckets durations", () => {
    const h = durationHistogram([0.5, 2, 30, 1000]);
    expect(Object.fromEntries(h.filter((b) => b.count).map((b) => [b.label, b.count]))).toEqual({ "<1h": 1, "1-4h": 1, "1-2d": 1, ">4w": 1 });
  });
});

describe("filters", () => {
  it("normalizes date bounds and parses query strings", () => {
    expect(normalizeBound("2026-01-05", false)).toBe("2026-01-05T00:00:00Z");
    expect(normalizeBound("2026-01-05", true)).toBe("2026-01-05T23:59:59Z");
    expect(normalizeBound("2026-01-05T10:00:00.123Z", false)).toBe("2026-01-05T10:00:00Z");
    expect(normalizeBound("nonsense", false)).toBeNull();
    const f = parseFilters(7, new URLSearchParams("from=2026-01-01&author=carol&includeBotPrs=true&path=src/"));
    expect(f).toMatchObject({ projectId: 7, from: "2026-01-01T00:00:00Z", author: "carol", path: "src/", excludeBotPrs: false });
    expect(parseFilters(7, new URLSearchParams()).excludeBotPrs).toBe(true);
  });
});

describe("feedback metrics", () => {
  it("counts substantive comments, human vs bot, ignoring noise and empty review wrappers", () => {
    const { db, filters } = seed();
    expect(commentCounts(db, filters())).toEqual({ total: 4, human: 2, bot: 2, aiSharePct: 50, prsWithComments: 2 });
  });

  it("applies author, path (prefix), date and category filters", () => {
    const { db, filters } = seed();
    expect(commentCounts(db, filters({ author: "carol" })).total).toBe(1); // her LGTM-style comment is noise
    expect(commentCounts(db, filters({ path: "src/a/" })).total).toBe(3);
    expect(commentCounts(db, filters({ path: "src/a/x" })).total).toBe(2);
    expect(commentCounts(db, filters({ from: "2026-01-02T00:00:00Z" })).total).toBe(2);
    expect(commentCounts(db, filters({ to: "2026-01-01T23:59:59Z" })).total).toBe(2);
    expect(commentCounts(db, filters({ category: "Error handling" })).total).toBe(2);
    expect(commentCounts(db, filters({ path: "%" })).total).toBe(0); // LIKE wildcards are escaped
  });

  it("breaks down by category with manual labels overriding the LLM, and ignores the category filter itself", () => {
    const { db, filters } = seed();
    const b = categoryBreakdown(db, filters({ category: "Error handling" }));
    expect(b.classified).toBe(3); // the unclassified bot comment is left out
    expect(b.rows).toEqual([
      { category: "Error handling", human: 1, bot: 1, total: 2, aiSharePct: 50 },
      { category: "Style", human: 1, bot: 0, total: 1, aiSharePct: 0 },
    ]);
    expect(aiShare(db, filters()).overall).toEqual({ bot: 2, total: 4, pct: 50 });
  });

  it("returns empty category data before classification", () => {
    const { db, pid } = seed();
    db.delete(schema.commentAnalysis).run();
    db.delete(schema.manualLabels).run();
    const b = categoryBreakdown(db, { projectId: pid, excludeBotPrs: true });
    expect(b).toEqual({ classified: 0, rows: [] });
    expect(commentCounts(db, { projectId: pid, excludeBotPrs: true }).total).toBe(5); // nothing is noise yet
  });

  it("treats analysis-flagged AI comments as bots even when GitHub says User", () => {
    const { db, pid, filters, comment } = seed();
    const sneaky = comment(2, "human-looking", "User", "issue");
    db.insert(schema.commentAnalysis).values({ commentId: sneaky.id, projectId: pid, isSubstantive: 1, isAiGenerated: 1 }).run();
    expect(commentCounts(db, filters()).bot).toBe(3);
  });

  it("lists bot authors but never individual humans", () => {
    const { db, filters } = seed();
    expect(botAuthors(db, filters()).map((b) => b.author).sort()).toEqual(["cursor[bot]", "review-bot[bot]"]);
  });

  it("groups inline comments by code area", () => {
    const { db, filters } = seed();
    expect(areaBreakdown(db, filters())).toEqual([
      { area: "src/a/", human: 1, bot: 2, total: 3 },
      { area: "docs/", human: 1, bot: 0, total: 1 },
    ]);
  });

  it("builds a daily trend", () => {
    const { db, filters } = seed();
    expect(commentTrend(db, filters())).toEqual({
      granularity: "day",
      points: [
        { period: "2026-01-01", human: 1, bot: 1 },
        { period: "2026-01-02", human: 1, bot: 1 },
      ],
    });
  });

  it("returns zeros, not NaN, for an empty project", () => {
    const { db } = memoryDb();
    const p = db.insert(schema.projects).values({ repoUrl: "x", owner: "o", name: "n" }).returning().get();
    const d = dashboard({ projectId: p.id, excludeBotPrs: true }, db);
    expect(d.counts).toEqual({ total: 0, human: 0, bot: 0, aiSharePct: null, prsWithComments: 0 });
    expect(d.velocity.timeToCloseMerged.quality).toBe("unavailable");
    expect(d.velocity.prs.total).toBe(0);
  });

  it("offers filter options", () => {
    const { db, pid } = seed();
    const o = filterOptions(db, pid);
    expect(o.authors.find((a) => a.login === "cursor[bot]")).toMatchObject({ isBot: true });
    expect(o.authors.find((a) => a.login === "dave")).toMatchObject({ isBot: false });
    expect(o.categories).toEqual(["Error handling", "Style"]);
    expect(o.areas).toEqual(["docs/", "src/", "src/a/"]);
  });
});

describe("velocity", () => {
  it("computes close times for merged and unmerged PRs separately, skipping open and bad-data PRs", () => {
    const { db, filters } = seed();
    const v = velocity(db, filters());
    expect(v.prs).toEqual({ total: 5, open: 1, merged: 2, closedUnmerged: 1 });
    expect(v.timeToCloseMerged).toMatchObject({ quality: "exact", value: { count: 2, medianHours: 30, meanHours: 30 } });
    expect(v.timeToCloseMerged.value?.p90Hours).toBeCloseTo(46);
    expect(v.timeToCloseUnmerged).toMatchObject({ quality: "exact", value: { count: 1, medianHours: 24 } });
  });

  it("excludes bot-authored PRs by default, and includes them on request", () => {
    const { db, filters } = seed();
    expect(velocity(db, filters({ excludeBotPrs: false })).timeToCloseMerged.value).toMatchObject({ count: 3, medianHours: 10 });
  });

  it("labels first-review time as approximate until enrichment, then exact", () => {
    expect(velocity(seed().db, seed().filters()).timeToFirstReview.quality).toBe("approximate");
    const a = seed();
    const v = velocity(a.db, a.filters());
    expect(v.timeToFirstReview.value).toMatchObject({ count: 2, medianHours: 4 });
    expect(v.timeToFirstReview.reason).toMatch(/approximated/i);
    const e = seed({ enriched: true });
    expect(velocity(e.db, e.filters()).timeToFirstReview.quality).toBe("exact");
  });

  it("marks review rounds and size segments unavailable until enriched, with an actionable reason", () => {
    const { db, filters } = seed();
    const v = velocity(db, filters());
    expect(v.reviewRounds).toMatchObject({ quality: "unavailable", value: null });
    expect(v.reviewRounds.reason).toMatch(/Enrich/);
    expect(v.sizeSegments.quality).toBe("unavailable");
  });

  it("computes review rounds and size segments when enriched", () => {
    const { db, pid, filters, comment } = seed({ enriched: true });
    const review = (prNumber: number, author: string, type: string, state: string) =>
      comment(prNumber, author, type, "review", { reviewState: state, body: "" });
    review(1, "carol", "User", "APPROVED");
    review(1, "erin", "User", "CHANGES_REQUESTED");
    review(1, "alice", "User", "COMMENTED"); // PR author's own review is ignored
    review(1, "review-bot[bot]", "Bot", "COMMENTED"); // bots ignored
    review(2, "dave", "User", "APPROVED");
    const v = velocity(db, filters());
    // PR1 has 3 submissions by non-author humans: carol's (empty) COMMENTED wrapper from the fixture, carol APPROVED, erin CHANGES_REQUESTED.
    expect(v.reviewRounds.value?.distribution.map((b) => [b.label, b.count])).toEqual([["0", 3], ["1", 1], ["2", 0], ["3", 1], ["4+", 0]]);
    expect(v.reviewRounds.value?.meanRounds).toBeCloseTo(0.8);
    const seg = Object.fromEntries((v.sizeSegments.value ?? []).map((s) => [s.key, s]));
    expect(seg.XS).toMatchObject({ prs: 1, medianCloseHours: 10, medianFirstReviewHours: 2 });
    expect(seg.M).toMatchObject({ prs: 1, medianCloseHours: 50 });
    expect(seg.L.prs).toBe(0);
    void pid;
  });

  it("filters velocity by date range and PR author", () => {
    const { db, filters } = seed();
    expect(velocity(db, filters({ from: "2026-01-03T00:00:00Z" })).prs.total).toBe(3); // PR3, PR4, PR6 (bot PR5 excluded)
    expect(velocity(db, filters({ author: "alice" })).prs.total).toBe(2);
  });
});

describe("prTable", () => {
  it("sorts with NULLs last, paginates, and links to GitHub", () => {
    const { db, filters } = seed();
    const asc = prTable(db, filters(), { sort: "timeToClose", dir: "asc" });
    expect(asc.total).toBe(5);
    expect(asc.rows.map((r) => r.number)).toEqual([1, 3, 2, 6, 4].slice(0, 3).concat(asc.rows.slice(3).map((r) => r.number)));
    expect(asc.rows.slice(0, 3).map((r) => r.number)).toEqual([1, 3, 2]); // 10h, 24h, 50h
    expect(asc.rows.slice(3).every((r) => r.timeToCloseHours === null)).toBe(true);
    const desc = prTable(db, filters(), { sort: "timeToClose", dir: "desc" });
    expect(desc.rows.slice(0, 3).map((r) => r.number)).toEqual([2, 3, 1]);
    expect(desc.rows.slice(3).every((r) => r.timeToCloseHours === null)).toBe(true);

    const page2 = prTable(db, filters(), { sort: "created", dir: "asc", page: 2, pageSize: 2 });
    expect(page2.rows.map((r) => r.number)).toEqual([3, 4]);
    expect(page2.rows[0].url).toBe("https://github.com/o/r/pull/3");
    expect(prTable(db, filters(), { sort: "comments", dir: "desc" }).rows[0]).toMatchObject({ number: 1, commentCount: 3 });
    expect(prTable(db, filters(), { sort: "size", dir: "desc" }).rows[0]).toMatchObject({ number: 2, sizeLines: 250 });
  });

  it("ignores unknown sort keys (no SQL injection through the sort parameter)", () => {
    const { db, filters } = seed();
    const bad = prTable(db, filters(), { sort: "number; DROP TABLE prs" as never });
    expect(bad.total).toBe(5);
    expect(db.select().from(schema.prs).all().length).toBe(6);
  });
});

describe("performance on a 500-PR dataset", () => {
  it("answers every dashboard query well under the 2s budget", () => {
    const { db } = memoryDb();
    const p = db.insert(schema.projects).values({ repoUrl: "x", owner: "o", name: "n", isEnriched: 1 }).returning().get();
    db.transaction((tx) => {
      let cid = 1;
      for (let n = 1; n <= 500; n++) {
        const created = Date.UTC(2026, 0, 1) + n * 3_600_000 * 7;
        const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");
        tx.insert(schema.prs)
          .values({
            id: n, projectId: p.id, number: n, author: `dev${n % 40}`, authorType: n % 25 === 0 ? "Bot" : "User",
            state: "merged", createdAt: iso(created), mergedAt: iso(created + (n % 90) * 3_600_000), closedAt: iso(created + (n % 90) * 3_600_000),
            firstReviewAt: iso(created + (n % 7) * 3_600_000), additions: n % 700, deletions: n % 130, changedFiles: 1 + (n % 20),
          })
          .run();
        for (let k = 0; k < 10; k++) {
          const row = tx
            .insert(schema.comments)
            .values({
              githubId: cid++, projectId: p.id, prId: n, type: k % 3 ? "review_comment" : "issue",
              author: k % 3 === 2 ? `bot${k}[bot]` : `rev${(n + k) % 30}`, authorType: k % 3 === 2 ? "Bot" : "User",
              body: "x", createdAt: iso(created + k * 600_000), path: `src/mod${k % 8}/sub${n % 5}/file${k}.ts`,
            })
            .returning()
            .get();
          tx.insert(schema.commentAnalysis).values({ commentId: row.id, projectId: p.id, isSubstantive: 1, category: `Cat ${k % 9}` }).run();
        }
      }
    });
    const f: MetricFilters = { projectId: p.id, excludeBotPrs: true };
    const t0 = performance.now();
    const d = dashboard(f, db);
    prTable(db, f, { sort: "timeToClose", dir: "desc", pageSize: 25 });
    filterOptions(db, p.id);
    const ms = performance.now() - t0;
    expect(d.counts.total).toBe(5000);
    expect(d.categories.rows).toHaveLength(9);
    expect(ms).toBeLessThan(750);
    console.log(`dashboard + table + filters for 500 PRs / 5000 comments: ${ms.toFixed(0)} ms`);
  }, 30_000); // building the 5,000-comment fixture (FTS triggers included) is slow when many test files run at once; only the query time below is asserted
});

describe("dashboard filters", () => {
  it("applies the author filter to comments only, not to velocity (comment author is not PR author)", () => {
    const { db, filters } = seed();
    const d = dashboard(filters({ author: "cursor[bot]" }), db);
    expect(d.counts.total).toBe(1);
    expect(d.velocity.timeToCloseMerged.value?.count).toBe(2);
    expect(d.velocity.prs.total).toBe(5);
  });
});
