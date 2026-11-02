import { beforeAll, describe, expect, it } from "vitest";
import { resetKeyCache } from "../../crypto";
import { schema } from "../../db";
import { createJob } from "../../jobs/repo";
import { memoryDb } from "../../__tests__/helpers";
import { updateSettings } from "../../settings";
import { getFilterSummary, listExcluded, runFilter, setOverride, startFilter, testFilter } from "../service";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-for-unit-tests";
  resetKeyCache();
});

type Seeded = ReturnType<typeof seed>;

function seed() {
  const { db } = memoryDb();
  const project = db.insert(schema.projects).values({ repoUrl: "https://github.com/o/r", owner: "o", name: "r" }).returning().get();
  db.insert(schema.prs).values({ id: 1, projectId: project.id, number: 1, author: "alice", authorType: "User" }).run();
  let gid = 1;
  const add = (author: string, authorType: string, type: "issue" | "review_comment" | "review", body: string) =>
    db
      .insert(schema.comments)
      .values({ githubId: gid++, projectId: project.id, prId: 1, type, author, authorType, body, createdAt: "2026-01-01T00:00:00Z" })
      .returning()
      .get();
  const c = {
    lgtm: add("bob", "User", "review_comment", "LGTM"),
    real: add("bob", "User", "review_comment", "This query runs inside the loop, hoist it."),
    thanksBut: add("carol", "User", "issue", "Thanks, but this will break X"),
    codecov: add("codecov[bot]", "Bot", "issue", "## Codecov Report"),
    cubic: add("cubic-dev-ai[bot]", "Bot", "review_comment", "P2: missing null check"),
    command: add("dave", "User", "issue", "@cubic-dev-ai review this"),
    empty: add("erin", "User", "review", ""),
  };
  return { db, project, pid: project.id, c, add };
}

const verdict = (t: Seeded, id: number) =>
  t.db.$client.prepare("SELECT is_substantive s, noise_rule r, is_ai_generated b, substantive_override o FROM comment_analysis WHERE comment_id = ?").get(id) as {
    s: number; r: string | null; b: number; o: number | null;
  };

describe("runFilter", () => {
  it("flags noise and bots and records the matching rule", () => {
    const t = seed();
    const r = runFilter(t.db, t.pid);
    expect(r).toEqual({ processed: 7, substantive: 3, noise: 4, bots: 2 });
    expect(verdict(t, t.c.lgtm.id)).toMatchObject({ s: 0, r: "ack", b: 0 });
    expect(verdict(t, t.c.real.id)).toMatchObject({ s: 1, r: null, b: 0 });
    expect(verdict(t, t.c.thanksBut.id)).toMatchObject({ s: 1, r: null }); // spec guard: "Thanks, but ..."
    expect(verdict(t, t.c.codecov.id)).toMatchObject({ s: 0, r: "bot-conversation", b: 1 });
    expect(verdict(t, t.c.cubic.id)).toMatchObject({ s: 1, r: null, b: 1 }); // inline bot findings are feedback
    expect(verdict(t, t.c.command.id)).toMatchObject({ s: 0, r: "bot-command" }); // cubic is a known bot in this project
    expect(verdict(t, t.c.empty.id)).toMatchObject({ s: 0, r: "empty" });
  });

  it("is idempotent: a second run changes nothing and creates no extra rows", () => {
    const t = seed();
    runFilter(t.db, t.pid);
    const snapshot = () => JSON.stringify(t.db.$client.prepare("SELECT * FROM comment_analysis ORDER BY comment_id").all());
    const before = snapshot();
    runFilter(t.db, t.pid);
    expect(snapshot()).toBe(before);
  });

  it("never clobbers classification written by later steps", () => {
    const t = seed();
    runFilter(t.db, t.pid);
    t.db.$client
      .prepare("UPDATE comment_analysis SET category = 'Performance', severity = 'high', confidence = 0.9, summary = 's', model = 'm' WHERE comment_id = ?")
      .run(t.c.real.id);
    runFilter(t.db, t.pid);
    expect(t.db.$client.prepare("SELECT category, severity, confidence, summary, model FROM comment_analysis WHERE comment_id = ?").get(t.c.real.id)).toEqual({
      category: "Performance", severity: "high", confidence: 0.9, summary: "s", model: "m",
    });
  });

  it("picks up new comments on a re-run (e.g. after a sync)", () => {
    const t = seed();
    runFilter(t.db, t.pid);
    t.add("zed", "User", "review_comment", "Please add a test for the empty case.");
    expect(getFilterSummary(t.db, t.pid)).toMatchObject({ totalComments: 8, filtered: 7, unfiltered: 1 });
    runFilter(t.db, t.pid);
    expect(getFilterSummary(t.db, t.pid)).toMatchObject({ unfiltered: 0, filtered: 8 });
  });

  it("only touches the given project", () => {
    const t = seed();
    const other = t.db.insert(schema.projects).values({ repoUrl: "https://github.com/x/y", owner: "x", name: "y" }).returning().get();
    t.db.insert(schema.prs).values({ id: 2, projectId: other.id, number: 1 }).run();
    t.db.insert(schema.comments).values({ githubId: 99, projectId: other.id, prId: 2, type: "issue", author: "q", authorType: "User", body: "lgtm" }).run();
    runFilter(t.db, t.pid);
    expect(getFilterSummary(t.db, other.id).filtered).toBe(0);
  });

  it("applies Settings changes on the next run (bot patterns, allow-list, custom rules, built-in toggles)", () => {
    const t = seed();
    runFilter(t.db, t.pid);
    expect(verdict(t, t.c.real.id).b).toBe(0);

    updateSettings({ botPatterns: ["bob"], noiseRules: [{ id: "r1", label: "Hoist remarks", pattern: "hoist it", enabled: true }], noiseBuiltinDisabled: ["ack"] }, t.db);
    runFilter(t.db, t.pid);
    expect(verdict(t, t.c.real.id)).toMatchObject({ b: 1, s: 0, r: "custom:r1" }); // pattern "bob" + custom rule
    expect(verdict(t, t.c.lgtm.id)).toMatchObject({ s: 1, r: null }); // "ack" switched off

    updateSettings({ botAllowList: ["bob"] }, t.db);
    runFilter(t.db, t.pid);
    expect(verdict(t, t.c.real.id).b).toBe(0); // allow-list wins over the pattern
    expect(verdict(t, t.c.codecov.id).b).toBe(1); // GitHub Bot accounts are unaffected
  });

  it("rejects invalid custom rule patterns when saving settings", () => {
    const t = seed();
    expect(() => updateSettings({ noiseRules: [{ id: "x", label: "x", pattern: "([bad", enabled: true }] }, t.db)).toThrow(/valid regular expression/);
  });

  it("processes 10,000 comments quickly (spec target: < 10 s)", () => {
    const t = seed();
    const insert = t.db.$client.prepare(
      "INSERT INTO comments (github_id, project_id, pr_id, type, author, author_type, body, created_at) VALUES (?, ?, 1, ?, ?, ?, ?, '2026-01-01T00:00:00Z')",
    );
    t.db.$client.transaction(() => {
      for (let i = 0; i < 10_000; i++) {
        const kind = i % 4;
        insert.run(1000 + i, t.pid, kind === 3 ? "issue" : "review_comment", kind === 3 ? "codecov[bot]" : `dev${i % 50}`, kind === 3 ? "Bot" : "User",
          kind === 0 ? "lgtm" : kind === 1 ? "👍" : kind === 2 ? `Please extract this helper into a function, see item ${i} for details.` : "Coverage report");
      }
    })();
    const t0 = performance.now();
    const r = runFilter(t.db, t.pid);
    const ms = performance.now() - t0;
    expect(r.processed).toBe(10_007);
    expect(ms).toBeLessThan(5000);
    console.log(`filter over ${r.processed} comments: ${ms.toFixed(0)} ms`);
  });
});

describe("author replies", () => {
  it("excludes comments written by the PR author and counts them under their own rule", () => {
    const t = seed();
    const reply = t.add("alice", "User", "review_comment", "Fixed in abc1234: now guards against null."); // alice authors PR #1
    runFilter(t.db, t.pid);
    expect(verdict(t, reply.id)).toMatchObject({ s: 0, r: "author-reply", b: 0 });
    expect(verdict(t, t.c.real.id).s).toBe(1); // a reviewer's comment is unaffected
    expect(getFilterSummary(t.db, t.pid).byRule.find((r) => r.ruleId === "author-reply")?.count).toBe(1);
    expect(testFilter(t.db, { login: "alice", body: "explained", isPrAuthor: true }).noise.ruleId).toBe("author-reply");
  });
});

describe("overrides", () => {
  it("keeps a comment despite the rules, and that choice survives re-runs", () => {
    const t = seed();
    runFilter(t.db, t.pid);
    setOverride(t.db, t.pid, t.c.lgtm.id, true);
    expect(verdict(t, t.c.lgtm.id)).toMatchObject({ s: 1, o: 1, r: "ack" });
    runFilter(t.db, t.pid);
    expect(verdict(t, t.c.lgtm.id)).toMatchObject({ s: 1, o: 1 });
    expect(getFilterSummary(t.db, t.pid).overridden).toBe(1);

    setOverride(t.db, t.pid, t.c.lgtm.id, null); // follow the rules again
    expect(verdict(t, t.c.lgtm.id)).toMatchObject({ s: 0, o: null });
  });

  it("can drop a comment the rules kept, and restoring brings it back", () => {
    const t = seed();
    runFilter(t.db, t.pid);
    setOverride(t.db, t.pid, t.c.real.id, false);
    expect(verdict(t, t.c.real.id)).toMatchObject({ s: 0, o: 0, r: "manual" });
    runFilter(t.db, t.pid);
    expect(verdict(t, t.c.real.id)).toMatchObject({ s: 0, o: 0 });
    setOverride(t.db, t.pid, t.c.real.id, null);
    expect(verdict(t, t.c.real.id)).toMatchObject({ s: 1, o: null });
  });

  it("rejects comments from other projects and comments that haven't been filtered", () => {
    const t = seed();
    expect(() => setOverride(t.db, t.pid, t.c.lgtm.id, true)).toThrow(/Run the filter/);
    expect(() => setOverride(t.db, t.pid + 99, t.c.lgtm.id, true)).toThrow(/doesn't belong/);
  });
});

describe("summary and samples", () => {
  it("summarizes counts, reasons and bot accounts", () => {
    const t = seed();
    runFilter(t.db, t.pid);
    const s = getFilterSummary(t.db, t.pid);
    expect(s).toMatchObject({ totalComments: 7, filtered: 7, unfiltered: 0, substantive: 3, noise: 4, bot: 2, botKept: 1, humanKept: 2, overridden: 0 });
    expect(Object.fromEntries(s.byRule.map((r) => [r.ruleId, r.count]))).toEqual({ ack: 1, "bot-conversation": 1, "bot-command": 1, empty: 1 });
    expect(s.byRule.find((r) => r.ruleId === "ack")?.label).toMatch(/Acknowledgement/);
    expect(s.bots).toEqual([
      { author: "codecov[bot]", total: 1, kept: 0, excluded: 1 },
      { author: "cubic-dev-ai[bot]", total: 1, kept: 1, excluded: 0 },
    ]);
  });

  it("lists excluded comments by rule, with pagination and override state", () => {
    const t = seed();
    runFilter(t.db, t.pid);
    const all = listExcluded(t.db, t.pid);
    expect(all.total).toBe(4);
    expect(listExcluded(t.db, t.pid, { ruleId: "ack" }).rows.map((r) => r.snippet)).toEqual(["LGTM"]);
    expect(listExcluded(t.db, t.pid, { page: 2, pageSize: 3 }).rows).toHaveLength(1);
    setOverride(t.db, t.pid, t.c.lgtm.id, true);
    expect(listExcluded(t.db, t.pid).total).toBe(3); // no longer excluded
    const kept = listExcluded(t.db, t.pid, { view: "overridden" });
    expect(kept.rows).toHaveLength(1);
    expect(kept.rows[0]).toMatchObject({ snippet: "LGTM", override: 1, ruleId: "ack", ruleLabel: expect.stringMatching(/Acknowledgement/) });
  });
});

describe("startFilter / testFilter", () => {
  it("queues one filter job at a time and not while an import is active", () => {
    const t = seed();
    const job = startFilter(t.pid, t.db);
    expect(job.type).toBe("filter");
    expect(() => startFilter(t.pid, t.db)).toThrow(/already running/);
    t.db.update(schema.jobs).set({ status: "done" }).run();
    createJob({ type: "extract", projectId: t.pid }, t.db);
    expect(() => startFilter(t.pid, t.db)).toThrow(/import to finish/);
    expect(() => startFilter(9999, t.db)).toThrow(/no longer exists/);
  });

  it("explains a hypothetical comment for the Settings 'try it' box", () => {
    const t = seed();
    expect(testFilter(t.db, { login: "x[bot]", authorType: "Bot", type: "issue", body: "Build passed" })).toMatchObject({
      bot: { isBot: true, reason: "account-type" },
      noise: { substantive: false, ruleId: "bot-conversation" },
    });
    expect(testFilter(t.db, { login: "alice", authorType: "User", body: "lgtm", disabledBuiltins: ["ack"] }).noise.substantive).toBe(true);
    expect(testFilter(t.db, { login: "alice", body: "wip: x", custom: [{ id: "w", label: "WIP", pattern: "^wip", enabled: true }] }).noise).toEqual({
      substantive: false, ruleId: "custom:w", label: "WIP",
    });
  });
});
