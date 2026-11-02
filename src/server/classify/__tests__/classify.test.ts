import { beforeAll, describe, expect, it } from "vitest";
import { resetKeyCache } from "../../crypto";
import { schema } from "../../db";
import { runFilter } from "../../filter/service";
import { createJob } from "../../jobs/repo";
import type { LlmConfig } from "../../llm/config";
import { FakeLlm } from "../../llm/__tests__/fake-llm";
import { LlmError } from "../../llm/types";
import { updateSettings } from "../../settings";
import { memoryDb } from "../../__tests__/helpers";
import { categoryBreakdown } from "../../metrics/queries";
import { CLASSIFY_PROMPT_VERSION } from "../prompts";
import {
  BATCH_SIZE, estimateClassification, getClassifyStatus, getLockedTaxonomy, pendingComments, resolveLabel, runClassification,
  spotCheckCsv, startClassifyJob, taxonomyHash,
} from "../service";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-for-unit-tests";
  resetKeyCache();
});

const cfg: LlmConfig = {
  projectId: "p",
  location: "us-central1",
  models: { bulk: "gemini-2.5-flash", strong: "gemini-2.5-pro", embedding: "gemini-embedding-001" },
  credentials: { client_email: "e", private_key: "k" },
  credentialsSource: "path",
  clientEmail: "e",
};

function seed(opts: { comments?: number; lock?: boolean } = {}) {
  const { db } = memoryDb();
  const project = db.insert(schema.projects).values({ repoUrl: "https://github.com/o/r", owner: "o", name: "r" }).returning().get();
  const pid = project.id;
  for (let n = 1; n <= 5; n++) db.insert(schema.prs).values({ id: n, projectId: pid, number: n, title: `PR ${n}`, author: "alice", authorType: "User" }).run();
  let gid = 1;
  const add = (body: string, author = "bob", authorType = "User", type: "issue" | "review_comment" = "review_comment") =>
    db.insert(schema.comments).values({ githubId: gid++, projectId: pid, prId: ((gid - 1) % 5) + 1, type, author, authorType, body, path: "src/a.ts", line: 3, diffHunk: "@@ -1 +1 @@\n-a\n+b", htmlUrl: `https://github.com/o/r/pull/1#c${gid}` }).returning().get();
  const n = opts.comments ?? 25;
  for (let i = 0; i < n; i++) add(i % 3 === 0 ? `Please add a test for case ${i}` : i % 3 === 1 ? `Handle the error from call ${i}` : `Rename variable ${i} to something clearer`);
  add("lgtm"); // filtered out as noise
  runFilter(db, pid);
  const tax = [
    ["Error handling", "Missing or weak error handling."],
    ["Testing", "Missing or weak tests."],
    ["Naming", "Unclear names."],
  ];
  tax.forEach(([name, description], i) => db.insert(schema.taxonomy).values({ projectId: pid, name, description, position: i, isLocked: opts.lock === false ? 0 : 1 }).run());
  db.insert(schema.taxonomy).values({ projectId: pid, name: "Unclear", description: "Ambiguous.", isSystem: 1, position: 99, isLocked: opts.lock === false ? 0 : 1 }).run();
  return { db, pid, add };
}

type Item = { id: number; category: string; secondaryCategory: string | null; severity: "low" | "medium" | "high"; isActionable: boolean; summary: string; confidence: number };

/** Classifies by keyword in the comment text shown in the prompt. */
const keyword = (confidence = 0.9) => (_req: unknown, ids: number[], prompt: string): { results: Item[] } => ({
  results: ids.map((id) => {
    const block = prompt.split(`[id=${id}]`)[1]?.split("[id=")[0] ?? "";
    const category = /test/i.test(block) ? "Testing" : /error/i.test(block) ? "Error handling" : "Naming";
    return { id, category, secondaryCategory: null, severity: "medium" as const, isActionable: true, summary: `About ${category}`, confidence };
  }),
});
const classifier = (fn = keyword()) => new FakeLlm((req, ids) => fn(req, ids, (req as { prompt: string }).prompt));

const rowOf = (t: ReturnType<typeof seed>, id: number) =>
  t.db.$client.prepare("SELECT * FROM comment_analysis WHERE comment_id = ?").get(id) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("taxonomy fingerprint", () => {
  it("is stable under reordering and case, and changes with names or descriptions", () => {
    const a = [{ name: "Testing", description: "t" }, { name: "Naming", description: "n" }];
    expect(taxonomyHash(a)).toBe(taxonomyHash([a[1], { name: "TESTING", description: "t" }]));
    expect(taxonomyHash(a)).not.toBe(taxonomyHash([a[0], { name: "Naming", description: "changed" }]));
    expect(taxonomyHash(a)).not.toBe(taxonomyHash([a[0]]));
  });
  it("requires a locked taxonomy", () => {
    const t = seed({ lock: false });
    expect(() => getLockedTaxonomy(t.db, t.pid)).toThrow(/Lock the taxonomy/);
    expect(() => estimateClassification(t.db, t.pid, {}, cfg)).toThrow(/Lock the taxonomy/);
  });
});

describe("resolveLabel", () => {
  it("keeps confident labels and files low-confidence ones under Unclear, remembering the guess", () => {
    expect(resolveLabel({ category: "Testing", secondaryCategory: "Naming", confidence: 0.9 })).toEqual({ category: "Testing", secondary: "Naming", low: false });
    expect(resolveLabel({ category: "Testing", secondaryCategory: "Testing", confidence: 0.9 }).secondary).toBeNull();
    expect(resolveLabel({ category: "Testing", secondaryCategory: "Naming", confidence: 0.3 })).toEqual({ category: "Unclear", secondary: "Testing", low: true });
    expect(resolveLabel({ category: "Unclear", secondaryCategory: null, confidence: 0.2 })).toMatchObject({ category: "Unclear", low: true });
  });
});

describe("estimate", () => {
  it("counts batches, tokens and cost for comments that need a label, excluding noise", () => {
    const t = seed({ comments: 25 });
    const e = estimateClassification(t.db, t.pid, {}, cfg);
    expect(e).toMatchObject({ eligible: 25, alreadyDone: 0, toClassify: 25, leftOut: 0, batches: Math.ceil(25 / BATCH_SIZE), model: "gemini-2.5-flash", approximate: true });
    expect(e.inputTokens).toBeGreaterThan(1000);
    expect(e.costUsd).toBeGreaterThan(0);
    expect(e.budget.withinBudget).toBe(true);
  });
  it("honours a scope limit and reports what was left out", () => {
    const t = seed({ comments: 25 });
    const e = estimateClassification(t.db, t.pid, { maxComments: 10 }, cfg);
    expect(e).toMatchObject({ toClassify: 10, leftOut: 15, batches: 1 });
  });
  it("refuses when nothing has been filtered", () => {
    const t = seed();
    t.db.delete(schema.commentAnalysis).run();
    expect(() => estimateClassification(t.db, t.pid, {}, cfg)).toThrow(/filter/i);
  });
});

describe("runClassification", () => {
  it("labels every kept comment, stores the metadata, and leaves the filter columns alone", async () => {
    const t = seed({ comments: 25 });
    const before = t.db.$client.prepare("SELECT comment_id, is_substantive, noise_rule, is_ai_generated FROM comment_analysis ORDER BY comment_id").all();
    const llm = classifier();
    const r = await runClassification(t.db, t.pid, llm, cfg);
    expect(r).toMatchObject({ classified: 25, failed: 0, lowConfidence: 0, budgetPaused: false, remaining: 0 });
    expect(llm.requests).toHaveLength(3); // 25 comments / batches of 10
    const first = pendingComments(t.db, t.pid, "other-model", "x")[0]; // any eligible comment
    const row = rowOf(t, first.id);
    expect(row).toMatchObject({ model: "gemini-2.5-flash", prompt_version: CLASSIFY_PROMPT_VERSION, severity: "medium", is_actionable: 1, confidence: 0.9 });
    expect(row.taxonomy_hash).toBe(getLockedTaxonomy(t.db, t.pid).hash);
    expect(row.analyzed_at).toBeTruthy();
    expect(row.summary).toMatch(/^About /);
    const after = t.db.$client.prepare("SELECT comment_id, is_substantive, noise_rule, is_ai_generated FROM comment_analysis ORDER BY comment_id").all();
    expect(after).toEqual(before);
    expect(t.db.select().from(schema.llmCalls).all().filter((c) => c.purpose === "classify")).toHaveLength(3);
  });

  it("sends only comments that survived the filter, with their context, and uses the locked names as an enum", async () => {
    const t = seed({ comments: 3 });
    const llm = classifier();
    await runClassification(t.db, t.pid, llm, cfg);
    const sent = llm.requests[0];
    expect(sent.prompt).not.toMatch(/lgtm/i);
    expect(sent.prompt).toContain("PR title: PR");
    expect(sent.prompt).toContain("Error handling: Missing or weak error handling.");
    expect(sent.prompt).toContain("code:");
    expect(sent).toMatchObject({ model: "gemini-2.5-flash", temperature: 0, thinkingBudget: 1024 });
    expect(JSON.stringify((await import("zod")).z.toJSONSchema(sent.schema))).toContain('"enum":["Error handling","Testing","Naming","Unclear"]');
  });

  it("is cached: a second run makes zero LLM calls, and new comments are the only ones sent", async () => {
    const t = seed({ comments: 12 });
    await runClassification(t.db, t.pid, classifier(), cfg);
    const idle = classifier();
    expect(await runClassification(t.db, t.pid, idle, cfg)).toMatchObject({ classified: 0, calls: 0, remaining: 0 });
    expect(idle.requests).toHaveLength(0);

    const fresh = t.add("Add a test for the empty list");
    runFilter(t.db, t.pid);
    const next = classifier();
    const r = await runClassification(t.db, t.pid, next, cfg);
    expect(r.classified).toBe(1);
    expect(next.requests).toHaveLength(1);
    expect(next.requests[0].prompt).toContain(`[id=${fresh.id}]`);
  });

  it("re-labels everything when the taxonomy, the model or the prompt version changes", async () => {
    const t = seed({ comments: 12 });
    await runClassification(t.db, t.pid, classifier(), cfg);
    expect(getClassifyStatus(t.db, t.pid, cfg.models.bulk)).toMatchObject({ eligible: 12, current: 12, stale: 0, unlabelled: 0 });

    // taxonomy edit (unlock, change a description, lock again)
    t.db.$client.prepare("UPDATE taxonomy SET description = 'Reworded.' WHERE name = 'Testing' AND project_id = ?").run(t.pid);
    expect(getClassifyStatus(t.db, t.pid, cfg.models.bulk)).toMatchObject({ current: 0, stale: 12 });
    expect(await runClassification(t.db, t.pid, classifier(), cfg)).toMatchObject({ classified: 12 });

    // different model
    const other = { ...cfg, models: { ...cfg.models, bulk: "gemini-2.5-flash-lite" } };
    expect(await runClassification(t.db, t.pid, classifier(), other)).toMatchObject({ classified: 12 });
    expect(rowOf(t, pendingComments(t.db, t.pid, "zzz", "zzz")[0].id).model).toBe("gemini-2.5-flash-lite");

    // older prompt version
    t.db.$client.prepare("UPDATE comment_analysis SET prompt_version = 'classify@v0' WHERE project_id = ?").run(t.pid);
    expect(await runClassification(t.db, t.pid, classifier(), other)).toMatchObject({ classified: 12 });
  });

  it("files low-confidence answers under Unclear and keeps the guess as the secondary category", async () => {
    const t = seed({ comments: 6 });
    const r = await runClassification(t.db, t.pid, classifier(keyword(0.3)), cfg);
    expect(r.lowConfidence).toBe(6);
    const row = t.db.$client.prepare("SELECT category, secondary_category s, confidence FROM comment_analysis WHERE category IS NOT NULL LIMIT 1").get() as { category: string; s: string; confidence: number };
    expect(row.category).toBe("Unclear");
    expect(["Testing", "Error handling", "Naming"]).toContain(row.s);
    expect(getClassifyStatus(t.db, t.pid, cfg.models.bulk).lowConfidence).toBe(6);
  });

  it("falls back to one comment per call when a batch answer is missing items", async () => {
    const t = seed({ comments: 4 });
    let calls = 0;
    const llm = new FakeLlm((req, ids) => {
      calls++;
      const all = keyword()(req, ids, (req as { prompt: string }).prompt).results;
      return { results: calls === 1 ? all.slice(0, 2) : all }; // first (batch) call drops two comments
    });
    const r = await runClassification(t.db, t.pid, llm, cfg);
    expect(r).toMatchObject({ classified: 4, failed: 0 });
    expect(llm.requests).toHaveLength(3); // 1 batch + 2 single retries
  });

  it("falls back per comment when the whole batch fails validation, and skips a comment that keeps failing", async () => {
    const t = seed({ comments: 3 });
    const ids = (pendingComments(t.db, t.pid, "x", "x")).map((c) => c.id);
    const bad = ids[1];
    const failures: number[] = [];
    const llm = new FakeLlm((req, found) => {
      if (found.length > 1) throw new LlmError("invalid_output", "bad json");
      if (found[0] === bad) throw new LlmError("invalid_output", "still bad");
      return keyword()(req, found, (req as { prompt: string }).prompt);
    });
    const r = await runClassification(t.db, t.pid, llm, cfg, {}, { onFailure: (id) => failures.push(id) });
    expect(r).toMatchObject({ classified: 2, failed: 1, remaining: 0 });
    expect(failures).toEqual([bad]);
    expect(rowOf(t, bad).category).toBeNull();
    // the failed comment stays pending, so the next run retries only it
    const next = classifier();
    expect(await runClassification(t.db, t.pid, next, cfg)).toMatchObject({ classified: 1 });
  });

  it("aborts at once on configuration errors instead of retrying every comment", async () => {
    const t = seed({ comments: 5 });
    const llm = new FakeLlm(() => {
      throw new LlmError("permission", "no access");
    });
    await expect(runClassification(t.db, t.pid, llm, cfg)).rejects.toMatchObject({ kind: "permission" });
    expect(llm.requests).toHaveLength(1);
  });

  it("stops at the budget cap, explains how much is left, and finishes after the cap is raised", async () => {
    const t = seed({ comments: 100 });
    updateSettings({ budgetCapUsd: 0.1 }, t.db); // each fake call costs ~$0.026, so one wave of 4 uses it up
    const first = await runClassification(t.db, t.pid, classifier(), cfg);
    expect(first.budgetPaused).toBe(true);
    expect(first.classified).toBe(40);
    expect(first.remaining).toBe(60);
    expect(first.costUsd).toBeLessThanOrEqual(0.12);
    expect(getClassifyStatus(t.db, t.pid, cfg.models.bulk)).toMatchObject({ current: 40, unlabelled: 60 });

    updateSettings({ budgetCapUsd: 5 }, t.db);
    const second = await runClassification(t.db, t.pid, classifier(), cfg);
    expect(second).toMatchObject({ classified: 60, budgetPaused: false, remaining: 0 });
  });

  it("calls the checkpoint between waves so pause/cancel can interrupt", async () => {
    const t = seed({ comments: 100 });
    let waves = 0;
    await expect(
      runClassification(t.db, t.pid, classifier(), cfg, {}, { checkpoint: () => { if (++waves === 2) throw new Error("paused"); } }),
    ).rejects.toThrow("paused");
    expect(getClassifyStatus(t.db, t.pid, cfg.models.bulk).current).toBe(40); // first wave was saved
  });
});

describe("status and manual labels", () => {
  it("reports category counts that match SQL, and a manual label overrides the model's", async () => {
    const t = seed({ comments: 12 });
    await runClassification(t.db, t.pid, classifier(), cfg);
    const sql = t.db.$client.prepare("SELECT category, COUNT(*) n FROM comment_analysis WHERE category IS NOT NULL GROUP BY category").all() as { category: string; n: number }[];
    const status = getClassifyStatus(t.db, t.pid, cfg.models.bulk);
    expect(Object.fromEntries(status.categories.map((c) => [c.category, c.total]))).toEqual(Object.fromEntries(sql.map((r) => [r.category, r.n])));

    const target = t.db.$client.prepare("SELECT comment_id FROM comment_analysis WHERE category = 'Naming' LIMIT 1").get() as { comment_id: number };
    t.db.insert(schema.manualLabels).values({ commentId: target.comment_id, projectId: t.pid, category: "Security" }).run();
    const rows = Object.fromEntries(categoryBreakdown(t.db, { projectId: t.pid, excludeBotPrs: true }).rows.map((r) => [r.category, r.total]));
    expect(rows.Security).toBe(1);
    expect(rows.Naming).toBe(Object.fromEntries(sql.map((r) => [r.category, r.n])).Naming - 1);
  });
});

describe("spot-check CSV", () => {
  async function labelled() {
    const t = seed({ comments: 30 });
    t.add('Quote "this", and a comma, and\na newline'); // awkward characters
    runFilter(t.db, t.pid);
    let k = 0;
    await runClassification(t.db, t.pid, new FakeLlm((req, ids) => ({ results: keyword()(req, ids, (req as { prompt: string }).prompt).results.map((r) => ({ ...r, confidence: 0.5 + (k++ % 10) / 20 })) })), cfg);
    return t;
  }
  const parse = (csv: string) => csv.trimEnd().split("\r\n");

  it("exports a seeded random sample with a blank column for the reviewer's own label", async () => {
    const t = await labelled();
    const a = spotCheckCsv(t.db, t.pid, { count: 10 });
    expect(spotCheckCsv(t.db, t.pid, { count: 10 })).toBe(a); // deterministic
    const lines = parse(a);
    expect(lines[0]).toBe("comment_id,pr_number,author,author_type,comment_type,path,line,category,secondary_category,severity,is_actionable,confidence,summary,comment,code,github_url,your_category");
    expect(lines).toHaveLength(11);
    expect(lines[1].endsWith(",")).toBe(true); // your_category is blank
    expect(spotCheckCsv(t.db, t.pid, { count: 10, seed: 99 })).not.toBe(a);
  });

  it("escapes quotes, commas and newlines", async () => {
    const t = await labelled();
    const all = spotCheckCsv(t.db, t.pid, { count: 1000 });
    expect(all).toContain('"Quote ""this"", and a comma, and\na newline"');
  });

  it("can list the least-confident labels first, and shows manual corrections as the category", async () => {
    const t = await labelled();
    const low = spotCheckCsv(t.db, t.pid, { count: 5, mode: "low-confidence" });
    const confidences = parse(low).slice(1).map((l) => Number(l.split(",").slice(-6)[0]));
    expect([...confidences].sort((x, y) => x - y)).toEqual(confidences);

    const id = (t.db.$client.prepare("SELECT comment_id FROM comment_analysis WHERE category IS NOT NULL LIMIT 1").get() as { comment_id: number }).comment_id;
    t.db.insert(schema.manualLabels).values({ commentId: id, projectId: t.pid, category: "Security" }).run();
    expect(spotCheckCsv(t.db, t.pid, { count: 1000 })).toContain(",Security,");
  });
});

describe("startClassifyJob", () => {
  it("queues one job at a time and refuses when there is nothing to do or the budget is gone", async () => {
    const t = seed({ comments: 12 });
    const job = startClassifyJob(t.db, t.pid, {}, cfg);
    expect(job.type).toBe("classify");
    expect(() => startClassifyJob(t.db, t.pid, {}, cfg)).toThrow(/already running/);
    t.db.update(schema.jobs).set({ status: "done" }).run();

    createJob({ type: "extract", projectId: t.pid }, t.db);
    expect(() => startClassifyJob(t.db, t.pid, {}, cfg)).toThrow(/import/i);
    t.db.update(schema.jobs).set({ status: "done" }).run();

    updateSettings({ budgetCapUsd: 0.0001 }, t.db);
    expect(() => startClassifyJob(t.db, t.pid, {}, cfg)).toThrow(/budget/i);
    updateSettings({ budgetCapUsd: 5 }, t.db);

    await runClassification(t.db, t.pid, classifier(), cfg);
    expect(() => startClassifyJob(t.db, t.pid, {}, cfg)).toThrow(/already classified/);
  });
});
