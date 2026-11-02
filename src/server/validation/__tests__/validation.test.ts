import { describe, expect, it } from "vitest";
import { schema } from "../../db";
import { memoryDb } from "../../__tests__/helpers";
import { acceptanceMarkdown, acceptanceReport, recordCriterion } from "../acceptance";
import { clearRating, nextItem, progress, rateSkill, ratingSummary, results, startSample, submitLabel, undoLabel, validationCsv, wilson } from "../service";

/** 20 classified comments: 10 "Error handling", 6 "Style", 4 "Testing"; 8 flagged as AI authored by two bots. */
function seed() {
  const { db } = memoryDb();
  const pid = db.insert(schema.projects).values({ repoUrl: "https://github.com/o/r", owner: "o", name: "r" }).returning().get().id;
  for (const [i, n] of ["Error handling", "Style", "Testing", "Unclear"].entries()) db.insert(schema.taxonomy).values({ projectId: pid, name: n, isLocked: 1, position: i }).run();
  for (let n = 1; n <= 5; n++) db.insert(schema.prs).values({ id: n, projectId: pid, number: n, title: `PR ${n}`, author: "alice", authorType: "User" }).run();
  const ids: number[] = [];
  const plan = [...Array(10).fill("Error handling"), ...Array(6).fill("Style"), ...Array(4).fill("Testing")];
  plan.forEach((category, i) => {
    const bot = i < 8;
    const c = db
      .insert(schema.comments)
      .values({ githubId: i + 1, projectId: pid, prId: (i % 5) + 1, type: "review_comment", author: bot ? (i % 2 ? "bot-a[bot]" : "bot-b[bot]") : "person", authorType: bot ? "Bot" : "User", body: `Comment ${i}`, createdAt: "2026-01-01T00:00:00Z", path: "src/a.ts" })
      .returning()
      .get();
    db.insert(schema.commentAnalysis).values({ commentId: c.id, projectId: pid, isSubstantive: 1, isAiGenerated: bot ? 1 : 0, category, summary: "SECRET SUMMARY", severity: "high", confidence: 0.77 }).run();
    ids.push(c.id);
  });
  return { db, pid, ids };
}

describe("wilson", () => {
  it("gives a sensible interval and handles the edges", () => {
    expect(wilson(0, 0)).toBeNull();
    const w = wilson(85, 100)!;
    expect(w.low).toBeGreaterThan(0.76);
    expect(w.low).toBeLessThan(0.78);
    expect(w.high).toBeGreaterThan(0.9);
    expect(wilson(100, 100)!.high).toBeCloseTo(1);
    expect(wilson(0, 10)!.low).toBeCloseTo(0);
  });
});

describe("sampling", () => {
  it("draws the requested number of distinct comments and a new sample each time", () => {
    const { db, pid } = seed();
    expect(startSample(db, pid, "category", 12)).toEqual({ batch: 1, size: 12 });
    const first = db.$client.prepare("SELECT comment_id FROM validation_samples WHERE batch = 1 ORDER BY id").all() as { comment_id: number }[];
    expect(new Set(first.map((r) => r.comment_id)).size).toBe(12);
    expect(startSample(db, pid, "category", 12).batch).toBe(2);
    const second = db.$client.prepare("SELECT comment_id FROM validation_samples WHERE batch = 2 ORDER BY id").all() as { comment_id: number }[];
    expect(second.map((r) => r.comment_id)).not.toEqual(first.map((r) => r.comment_id));
  });

  it("is reproducible: the same project and batch number give the same sample", () => {
    const a = seed();
    const b = seed();
    startSample(a.db, a.pid, "category", 10);
    startSample(b.db, b.pid, "category", 10);
    const ids = (t: ReturnType<typeof seed>) => (t.db.$client.prepare("SELECT comment_id FROM validation_samples ORDER BY id").all() as { comment_id: number }[]).map((r) => r.comment_id);
    expect(ids(a)).toEqual(ids(b));
  });

  it("caps at the pool size and refuses when there is nothing to sample", () => {
    const { db, pid } = seed();
    expect(startSample(db, pid, "category", 500).size).toBe(20);
    expect(startSample(db, pid, "bot", 100).size).toBe(8); // only the AI-flagged comments
    const empty = memoryDb().db;
    const p2 = empty.insert(schema.projects).values({ repoUrl: "https://github.com/x/y" }).returning().get().id;
    expect(() => startSample(empty, p2, "category")).toThrow(/Run classification first/);
  });
});

describe("blind labelling", () => {
  it("never shows the system's answer, summary, confidence or severity", () => {
    const { db, pid } = seed();
    startSample(db, pid, "category", 5);
    const item = nextItem(db, pid, "category")!;
    expect(JSON.stringify(item)).not.toMatch(/SECRET SUMMARY|Error handling|Style|Testing|0\.77|high/);
    expect(item.author).toBeNull(); // the author is only shown in the bot check
    startSample(db, pid, "bot", 5);
    expect(nextItem(db, pid, "bot")!.author).toMatch(/bot-[ab]\[bot\]/);
  });

  it("walks the queue, tracks progress, validates answers and supports skip and undo", () => {
    const { db, pid } = seed();
    startSample(db, pid, "category", 5);
    expect(progress(db, pid, "category")).toMatchObject({ total: 5, labelled: 0 });
    const a = nextItem(db, pid, "category")!;
    expect(() => submitLabel(db, pid, a.sampleId, "Made up")).toThrow(/taxonomy/);
    submitLabel(db, pid, a.sampleId, "style"); // case-insensitive
    const b = nextItem(db, pid, "category")!;
    expect(b.sampleId).not.toBe(a.sampleId);
    submitLabel(db, pid, b.sampleId, null); // skip
    expect(progress(db, pid, "category")).toMatchObject({ labelled: 2, skipped: 1 });
    undoLabel(db, pid, b.sampleId);
    expect(nextItem(db, pid, "category")!.sampleId).toBe(b.sampleId);
    expect(() => submitLabel(db, pid, 9999, "Style")).toThrow(/doesn't exist/);
  });

  it("bot check only accepts bot or human, and old batches can no longer be labelled", () => {
    const { db, pid } = seed();
    startSample(db, pid, "bot", 5);
    const x = nextItem(db, pid, "bot")!;
    expect(() => submitLabel(db, pid, x.sampleId, "maybe")).toThrow(/bot.*human/);
    startSample(db, pid, "bot", 5);
    expect(() => submitLabel(db, pid, x.sampleId, "bot")).toThrow(/replaced/);
  });
});

describe("results", () => {
  /** Label every sampled item: agree on Error handling, always say "Style" for the rest. */
  function labelAll(t: ReturnType<typeof seed>) {
    startSample(t.db, t.pid, "category", 20);
    const rows = t.db.$client.prepare("SELECT id, model_value AS model FROM validation_samples ORDER BY id").all() as { id: number; model: string }[];
    for (const r of rows) submitLabel(t.db, t.pid, r.id, r.model === "Error handling" ? "Error handling" : "Style");
  }

  it("computes agreement overall and per category, the confusions, and an interval", () => {
    const t = seed();
    labelAll(t);
    const r = results(t.db, t.pid, "category");
    // 10 Error handling agree; 6 Style agree; 4 Testing were called Style (disagree)
    expect(r).toMatchObject({ sampled: 20, counted: 20, agreed: 16, skipped: 0, meetsTarget: true });
    expect(r.agreement).toBeCloseTo(0.8);
    expect(r.interval!.low).toBeLessThan(0.8);
    expect(r.perCategory).toEqual([
      { category: "Error handling", n: 10, agreed: 10, agreement: 1 },
      { category: "Style", n: 6, agreed: 6, agreement: 1 },
      { category: "Testing", n: 4, agreed: 0, agreement: 0 },
    ]);
    expect(r.confusions).toEqual([{ model: "Testing", human: "Style", count: 4 }]);
  });

  it("leaves skipped items out of the denominator and reports nothing before any label", () => {
    const t = seed();
    startSample(t.db, t.pid, "category", 6);
    expect(results(t.db, t.pid, "category")).toMatchObject({ counted: 0, agreement: null, meetsTarget: null });
    const rows = t.db.$client.prepare("SELECT id, model_value AS model FROM validation_samples ORDER BY id").all() as { id: number; model: string }[];
    submitLabel(t.db, t.pid, rows[0].id, rows[0].model);
    submitLabel(t.db, t.pid, rows[1].id, null);
    const r = results(t.db, t.pid, "category");
    expect(r).toMatchObject({ sampled: 6, counted: 1, skipped: 1, agreed: 1, agreement: 1 });
  });

  it("bot check reports precision and the wrongly flagged accounts", () => {
    const t = seed();
    startSample(t.db, t.pid, "bot", 8);
    const rows = t.db.$client.prepare("SELECT v.id, c.author FROM validation_samples v JOIN comments c ON c.id = v.comment_id ORDER BY v.id").all() as { id: number; author: string }[];
    for (const r of rows) submitLabel(t.db, t.pid, r.id, r.author === "bot-a[bot]" ? "human" : "bot"); // pretend bot-a is really a person
    const r = results(t.db, t.pid, "bot");
    expect(r.counted).toBe(8);
    expect(r.agreed).toBe(4);
    expect(r.agreement).toBe(0.5);
    expect(r.meetsTarget).toBe(false);
    expect(r.falsePositiveAuthors).toEqual([{ author: "bot-a[bot]", count: 4 }]);
  });

  it("exports the sample with the agreement column", () => {
    const t = seed();
    labelAll(t);
    const lines = validationCsv(t.db, t.pid, "category").trim().split("\n");
    expect(lines[0]).toBe("sample_id,pr,path,system_answer,your_answer,agree,link");
    expect(lines).toHaveLength(21);
    expect(lines.filter((l) => l.includes(",yes,"))).toHaveLength(16);
  });

  it("uses the model's label, not a manual correction", () => {
    const t = seed();
    t.db.insert(schema.manualLabels).values({ commentId: t.ids[0], projectId: t.pid, category: "Testing" }).run();
    startSample(t.db, t.pid, "category", 20);
    const row = t.db.$client.prepare("SELECT model_value AS m FROM validation_samples WHERE comment_id = ?").get(t.ids[0]) as { m: string };
    expect(row.m).toBe("Error handling");
  });
});

describe("skill ratings", () => {
  function withSkills() {
    const t = seed();
    for (const slug of ["review-a", "review-b", "review-c", "review-d"]) t.db.insert(schema.artifacts).values({ projectId: t.pid, kind: "skill", slug, version: 1, content: "x", source: "generated" }).run();
    return t;
  }

  it("passes a file only with 2+ reviewers who all found it usable, and counts unrated files against the share", () => {
    const { db, pid } = withSkills();
    rateSkill(db, pid, "review-a", "Asha", "usable");
    rateSkill(db, pid, "review-a", "Ben", "minor_edits");
    rateSkill(db, pid, "review-b", "Asha", "usable");
    rateSkill(db, pid, "review-b", "Ben", "unusable");
    rateSkill(db, pid, "review-c", "Asha", "usable"); // only one reviewer
    const s = ratingSummary(db, pid);
    expect(s).toMatchObject({ totalSkills: 4, assessed: 2, passing: 1, usableShare: 0.25, meetsTarget: false, reviewerNames: ["Asha", "Ben"] });
    expect(s.skills.find((x) => x.slug === "review-c")!.passes).toBeNull();
    expect(s.skills.find((x) => x.slug === "review-b")!.passes).toBe(false);
  });

  it("re-rating replaces, clearing removes, and bad input is refused", () => {
    const { db, pid } = withSkills();
    rateSkill(db, pid, "review-a", "Asha", "unusable", "too vague");
    rateSkill(db, pid, "review-a", "Asha", "usable");
    expect(ratingSummary(db, pid).skills[0].ratings).toEqual([{ reviewer: "Asha", rating: "usable", notes: null }]);
    clearRating(db, pid, "review-a", "Asha");
    expect(ratingSummary(db, pid).skills[0].ratings).toEqual([]);
    expect(() => rateSkill(db, pid, "review-a", "A", "usable")).toThrow(/name/);
    expect(() => rateSkill(db, pid, "review-zzz", "Asha", "usable")).toThrow(/doesn't exist/);
  });
});

describe("acceptance report", () => {
  it("reports measured numbers, lets a person record a verdict, and exports Markdown", () => {
    const t = seed();
    let r = acceptanceReport(t.db, t.pid);
    expect(r.criteria.map((c) => c.id)).toEqual(["1", "1b", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect(r.criteria.find((c) => c.id === "2")).toMatchObject({ status: "pass", recordedBy: "measured" }); // no duplicates among 20 comments
    expect(r.criteria.find((c) => c.id === "3")!.status).toBe("pending");

    recordCriterion(t.db, t.pid, "9", "pass", "Tried by a colleague on 2026-10-06");
    r = acceptanceReport(t.db, t.pid);
    expect(r.criteria.find((c) => c.id === "9")).toMatchObject({ status: "pass", recordedBy: "person", note: "Tried by a colleague on 2026-10-06" });
    expect(r.summary.pass).toBe(2);

    expect(() => recordCriterion(t.db, t.pid, "99", "pass", "")).toThrow(/Unknown/);
    const md = acceptanceMarkdown(t.db, t.pid, "o/r");
    expect(md).toContain("# Acceptance results: o/r");
    expect(md).toContain("| 9 |");
    expect(md).toContain("recorded by a person");
  });

  it("criterion 3 only passes on a full 100-comment sample that meets the target", () => {
    const t = seed();
    startSample(t.db, t.pid, "category", 20);
    const rows = t.db.$client.prepare("SELECT id, model_value AS m FROM validation_samples").all() as { id: number; m: string }[];
    for (const row of rows) submitLabel(t.db, t.pid, row.id, row.m);
    const c3 = acceptanceReport(t.db, t.pid).criteria.find((c) => c.id === "3")!;
    expect(c3.measured).toMatch(/Only 20 labelled/);
    expect(c3.autoStatus).toBe("pending");
  });
});
