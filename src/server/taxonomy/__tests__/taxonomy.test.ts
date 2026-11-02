import { beforeAll, describe, expect, it } from "vitest";
import { resetKeyCache } from "../../crypto";
import { schema } from "../../db";
import { createJob } from "../../jobs/repo";
import type { LlmConfig } from "../../llm/config";
import type { JsonRequest, JsonResult, LlmProvider } from "../../llm/types";
import { updateSettings } from "../../settings";
import { memoryDb } from "../../__tests__/helpers";
import { runFilter } from "../../filter/service";
import {
  addCategory, deleteCategory, estimateDiscovery, getTaxonomy, listCategorySamples, mergeCategories,
  normalizePlacements, runDiscovery, runSplit, setLocked, startTaxonomyJob, updateCategory,
} from "../service";
import { PROMPT_VERSIONS, renderComment } from "../prompts";
import { countEligible, mulberry32, sampleComments, spreadAcrossPrs } from "../sampling";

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

/** Fake LLM: the responder sees the prompt and returns whatever data the test wants. */
class FakeLlm implements LlmProvider {
  requests: JsonRequest<unknown>[] = [];
  constructor(private responder: (req: JsonRequest<unknown>, ids: number[]) => unknown) {}
  async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
    this.requests.push(req as JsonRequest<unknown>);
    const ids = [...req.prompt.matchAll(/\[id=(\d+)\]/g)].map((m) => Number(m[1]));
    const data = req.schema.parse(this.responder(req as JsonRequest<unknown>, ids));
    return { data, usage: { inputTokens: 20_000, outputTokens: 8_000, thinkingTokens: 6_000 }, model: req.model, attempts: 1 };
  }
  async embed(): Promise<never> {
    throw new Error("not used");
  }
}

/** Splits the sampled ids round-robin into the named categories; the last 2 go to unclearIds. */
const roundRobin = (names: string[]) => (_req: JsonRequest<unknown>, ids: number[]) => ({
  categories: names.map((name, i) => ({
    name,
    description: `Feedback about ${name.toLowerCase()}.`,
    comments: ids.slice(0, -2).filter((_, k) => k % names.length === i).map((id) => ({ id, confidence: 0.8 })),
  })),
  unclearIds: ids.slice(-2),
});

function seed(opts: { humans?: number; bots?: number; prs?: number } = {}) {
  const { db } = memoryDb();
  const project = db.insert(schema.projects).values({ repoUrl: "https://github.com/o/r", owner: "o", name: "r" }).returning().get();
  const prs = opts.prs ?? 10;
  for (let n = 1; n <= prs; n++) db.insert(schema.prs).values({ id: n, projectId: project.id, number: n, author: "alice", authorType: "User" }).run();
  let gid = 1;
  const add = (prId: number, author: string, type: string, kind: "issue" | "review_comment", body: string, extra: Partial<typeof schema.comments.$inferInsert> = {}) =>
    db.insert(schema.comments).values({ githubId: gid++, projectId: project.id, prId, type: kind, author, authorType: type, body, createdAt: "2026-01-01T00:00:00Z", path: kind === "review_comment" ? "src/a.ts" : null, diffHunk: kind === "review_comment" ? "@@ -1 +1 @@\n-a\n+b" : null, ...extra }).returning().get();
  for (let i = 0; i < (opts.humans ?? 30); i++) add((i % prs) + 1, `dev${i % 5}`, "User", "review_comment", `Please handle the error case number ${i} here.`);
  for (let i = 0; i < (opts.bots ?? 30); i++) add((i % prs) + 1, "cubic-dev-ai[bot]", "Bot", "review_comment", `P2: possible null dereference variant ${i}.`);
  return { db, pid: project.id, add };
}

describe("sampling", () => {
  it("is deterministic and capped, with a balanced human/bot mix spread across PRs", () => {
    const t = seed({ humans: 80, bots: 80, prs: 20 });
    const a = sampleComments(t.db, t.pid, { size: 40 });
    const b = sampleComments(t.db, t.pid, { size: 40 });
    expect(a.map((s) => s.id)).toEqual(b.map((s) => s.id));
    expect(a).toHaveLength(40);
    expect(a.filter((s) => s.isBot)).toHaveLength(20);
    expect(new Set(a.map((s) => s.prNumber)).size).toBeGreaterThanOrEqual(18); // spread, not clustered on a few PRs
    expect(sampleComments(t.db, t.pid, { size: 40, seed: 1 }).map((s) => s.id)).not.toEqual(a.map((s) => s.id));
  });

  it("gives unused bot quota back to people, and returns everything when there are few comments", () => {
    const t = seed({ humans: 50, bots: 2, prs: 5 });
    const s = sampleComments(t.db, t.pid, { size: 30 });
    expect(s).toHaveLength(30);
    expect(s.filter((x) => x.isBot)).toHaveLength(2);
    expect(sampleComments(t.db, t.pid, { size: 500 })).toHaveLength(52);
  });

  it("excludes noise and empty comments, and carries the diff hunk and parent comment", () => {
    const t = seed({ humans: 2, bots: 0, prs: 2 });
    const noisy = t.add(1, "bob", "User", "review_comment", "lgtm");
    t.add(1, "bob", "User", "review_comment", "   ");
    runFilter(t.db, t.pid);
    expect(countEligible(t.db, t.pid)).toBe(2);
    const parent = t.add(2, "carol", "User", "review_comment", "Why not use a map?");
    runFilter(t.db, t.pid);
    const reply = t.add(2, "dave", "User", "review_comment", "Because order matters here.", { inReplyToId: parent.githubId });
    runFilter(t.db, t.pid);
    const s = sampleComments(t.db, t.pid, { size: 50 });
    expect(s.find((x) => x.id === noisy.id)).toBeUndefined();
    const r = s.find((x) => x.id === reply.id)!;
    expect(r.parentBody).toBe("Why not use a map?");
    expect(r.diffHunk).toContain("@@");
  });

  it("spreadAcrossPrs round-robins and the PRNG is stable", () => {
    const items = [1, 1, 1, 2, 2, 3].map((prId, id) => ({ prId, id }));
    const picked = spreadAcrossPrs(items, 3, mulberry32(1));
    expect(new Set(picked.map((p) => p.prId)).size).toBe(3);
    expect(mulberry32(5)()).toBe(mulberry32(5)());
  });

  it("redacts secrets before comments are rendered for the model", () => {
    const text = renderComment({ id: 1, prNumber: 1, author: "x", isBot: false, type: "review_comment", path: "a.ts", line: 3, body: "Leaked ghp_abcdefghij1234567890ABCD and mail bob@example.com", diffHunk: "+key = 'AKIAIOSFODNN7EXAMPLE'", parentBody: null });
    expect(text).not.toMatch(/ghp_abcdefghij|bob@example|AKIAIOSFODNN7/);
    expect(text).toContain("[id=1]");
  });
});

describe("normalizePlacements", () => {
  it("drops unknown ids, keeps the first assignment, renames duplicates, and sends the reserved name's comments to Unclear", () => {
    const set = {
      categories: [
        { name: "Testing", description: "Tests.", comments: [{ id: 1, confidence: 0.9 }, { id: 99, confidence: 1 }, { id: 2, confidence: 0.5 }] },
        { name: "testing", description: "Dup name.", comments: [{ id: 2, confidence: 0.9 }, { id: 3, confidence: 0.7 }] },
        { name: "Unclear", description: "Reserved.", comments: [{ id: 4, confidence: 0.4 }] },
      ],
      unclearIds: [5],
    };
    const { placements, unclear } = normalizePlacements(set, new Set([1, 2, 3, 4, 5, 6]));
    expect(placements.map((p) => [p.name, p.comments.map((c) => c.id)])).toEqual([["Testing", [1, 2]], ["testing 2", [3]]]);
    expect(unclear.sort()).toEqual([4, 5, 6]);
  });
});

describe("estimateDiscovery", () => {
  it("estimates tokens and cost (including thinking) and reports the budget", () => {
    const t = seed();
    const e = estimateDiscovery(t.db, t.pid, cfg);
    expect(e).toMatchObject({ sampleSize: 60, eligibleComments: 60, model: "gemini-2.5-pro", approximate: true });
    expect(e.inputTokens).toBeGreaterThan(500);
    expect(e.outputTokens).toBeGreaterThan(6000); // thinking overhead is included
    expect(e.costUsd).toBeGreaterThan(0);
    expect(e.budget).toMatchObject({ capUsd: 5, spentUsd: 0, withinBudget: true });
  });
  it("refuses when there is nothing to analyze", () => {
    const t = seed({ humans: 0, bots: 0 });
    expect(() => estimateDiscovery(t.db, t.pid, cfg)).toThrow(/no comments/i);
  });
});

describe("runDiscovery", () => {
  it("persists proposals with examples, adds Unclear, records usage, and never sends secrets", async () => {
    const t = seed();
    t.add(1, "eve", "User", "review_comment", "Do not commit ghp_abcdefghij1234567890ABCD");
    const llm = new FakeLlm(roundRobin(["Error handling", "Testing", "Naming"]));
    const r = await runDiscovery(t.db, t.pid, llm, cfg);
    expect(r).toMatchObject({ categories: 3, sampleSize: 61, unclear: 2 });
    expect(r.costUsd).toBeGreaterThan(0);

    const view = getTaxonomy(t.db, t.pid);
    expect(view.locked).toBe(false);
    expect(view.categories.map((c) => c.name)).toEqual(["Error handling", "Testing", "Naming", "Unclear"]); // Unclear last
    expect(view.categories.find((c) => c.name === "Unclear")).toMatchObject({ isSystem: true, count: 2 });
    expect(view.categories.reduce((s, c) => s + c.count, 0)).toBe(61); // every sampled comment is placed exactly once
    expect(view.sampleSize).toBe(61);

    const sent = llm.requests[0];
    expect(sent.model).toBe("gemini-2.5-pro");
    expect(sent.prompt).not.toContain("ghp_abcdefghij");
    expect(sent.prompt).toContain("Starting hints");
    const calls = t.db.select().from(schema.llmCalls).all();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ purpose: "taxonomy-discovery", promptVersion: PROMPT_VERSIONS.discovery, projectId: t.pid });
  });

  it("replaces earlier proposals when re-run", async () => {
    const t = seed();
    await runDiscovery(t.db, t.pid, new FakeLlm(roundRobin(["A one", "B two"])), cfg);
    await runDiscovery(t.db, t.pid, new FakeLlm(roundRobin(["C three", "D four", "E five"])), cfg);
    expect(getTaxonomy(t.db, t.pid).categories.map((c) => c.name)).toEqual(["C three", "D four", "E five", "Unclear"]);
  });

  it("is blocked by a locked taxonomy and by an exhausted budget", async () => {
    const t = seed();
    await runDiscovery(t.db, t.pid, new FakeLlm(roundRobin(["A one", "B two"])), cfg);
    setLocked(t.db, t.pid, true);
    await expect(runDiscovery(t.db, t.pid, new FakeLlm(roundRobin(["X x", "Y y"])), cfg)).rejects.toThrow(/locked/);
    setLocked(t.db, t.pid, false);
    updateSettings({ budgetCapUsd: 0.0001 }, t.db);
    const llm = new FakeLlm(roundRobin(["X x", "Y y"]));
    await expect(runDiscovery(t.db, t.pid, llm, cfg)).rejects.toThrow(/budget/i);
    expect(llm.requests).toHaveLength(0); // nothing was sent
  });

  it("fails with a clear message if the model returns no usable categories", async () => {
    const t = seed();
    const llm = new FakeLlm((_r, ids) => ({ categories: [{ name: "Ghost", description: "Nothing real.", comments: [{ id: 9999, confidence: 1 }] }, { name: "Spirit", description: "Also nothing.", comments: [{ id: 8888, confidence: 1 }] }], unclearIds: ids }));
    await expect(runDiscovery(t.db, t.pid, llm, cfg)).rejects.toThrow(/usable categories/);
    expect(getTaxonomy(t.db, t.pid).categories).toHaveLength(0);
  });
});

describe("editing", () => {
  async function discovered() {
    const t = seed();
    await runDiscovery(t.db, t.pid, new FakeLlm(roundRobin(["Error handling", "Testing", "Naming"])), cfg);
    const v = getTaxonomy(t.db, t.pid);
    const id = (name: string) => v.categories.find((c) => c.name === name)!.id;
    return { ...t, id };
  }

  it("renames and re-describes, rejecting duplicates and protecting Unclear", async () => {
    const t = await discovered();
    updateCategory(t.db, t.pid, t.id("Testing"), { name: "Test coverage", description: "  Missing or weak tests. " });
    expect(getTaxonomy(t.db, t.pid).categories.find((c) => c.name === "Test coverage")?.description).toBe("Missing or weak tests.");
    expect(() => updateCategory(t.db, t.pid, t.id("Naming"), { name: "error HANDLING" })).toThrow(/already exists/);
    expect(() => updateCategory(t.db, t.pid, t.id("Unclear"), { name: "Other" })).toThrow(/can't be renamed/);
    expect(() => updateCategory(t.db, t.pid, t.id("Naming"), { name: "Unclear" })).toThrow(/reserved/);
    expect(() => updateCategory(t.db, t.pid, t.id("Naming"), { name: "x" })).toThrow(/at least 2/);
    updateCategory(t.db, t.pid, t.id("Unclear"), { description: "Anything ambiguous." }); // description may change
  });

  it("adds categories and rejects reserved or duplicate names", async () => {
    const t = await discovered();
    const c = addCategory(t.db, t.pid, { name: "  Accessibility ", description: "a11y issues" });
    expect(c).toMatchObject({ name: "Accessibility", source: "user" });
    expect(getTaxonomy(t.db, t.pid).categories.find((x) => x.name === "Accessibility")?.count).toBe(0);
    expect(() => addCategory(t.db, t.pid, { name: "accessibility" })).toThrow(/already exists/);
    expect(() => addCategory(t.db, t.pid, { name: "unclear" })).toThrow(/reserved/);
  });

  it("deleting a category moves its examples to Unclear; Unclear itself is protected", async () => {
    const t = await discovered();
    const before = getTaxonomy(t.db, t.pid);
    const testing = before.categories.find((c) => c.name === "Testing")!;
    const unclear = before.categories.find((c) => c.name === "Unclear")!;
    deleteCategory(t.db, t.pid, testing.id);
    const after = getTaxonomy(t.db, t.pid);
    expect(after.categories.find((c) => c.name === "Testing")).toBeUndefined();
    expect(after.categories.find((c) => c.name === "Unclear")!.count).toBe(unclear.count + testing.count);
    expect(() => deleteCategory(t.db, t.pid, unclear.id)).toThrow(/can't be deleted/);
  });

  it("merges one category into another without losing examples", async () => {
    const t = await discovered();
    const before = getTaxonomy(t.db, t.pid);
    const a = before.categories.find((c) => c.name === "Naming")!;
    const b = before.categories.find((c) => c.name === "Testing")!;
    mergeCategories(t.db, t.pid, a.id, b.id);
    const after = getTaxonomy(t.db, t.pid);
    expect(after.categories.find((c) => c.name === "Naming")).toBeUndefined();
    expect(after.categories.find((c) => c.name === "Testing")!.count).toBe(a.count + b.count);
    expect(() => mergeCategories(t.db, t.pid, b.id, b.id)).toThrow(/different/);
    expect(() => mergeCategories(t.db, t.pid, t.id("Unclear"), b.id)).toThrow(/can't be merged/);
  });

  it("locks only with at least two real categories, then freezes every edit until unlocked", async () => {
    const t = await discovered();
    setLocked(t.db, t.pid, true);
    expect(getTaxonomy(t.db, t.pid).locked).toBe(true);
    expect(() => updateCategory(t.db, t.pid, t.id("Testing"), { name: "Other name" })).toThrow(/locked/);
    expect(() => addCategory(t.db, t.pid, { name: "New one" })).toThrow(/locked/);
    expect(() => deleteCategory(t.db, t.pid, t.id("Testing"))).toThrow(/locked/);
    expect(() => startTaxonomyJob(t.db, t.pid, { mode: "discover" }, cfg)).toThrow(/locked/);
    setLocked(t.db, t.pid, false);
    expect(getTaxonomy(t.db, t.pid).locked).toBe(false);

    const lonely = seed();
    addCategory(lonely.db, lonely.pid, { name: "Only one" });
    expect(() => setLocked(lonely.db, lonely.pid, true)).toThrow(/at least two/);
  });

  it("lists a category's examples best-match first, with context for the editor", async () => {
    const t = await discovered();
    const naming = getTaxonomy(t.db, t.pid).categories.find((c) => c.name === "Naming")!;
    t.db.$client.prepare("UPDATE taxonomy_samples SET confidence = 0.99 WHERE taxonomy_id = ? AND comment_id = (SELECT MIN(comment_id) FROM taxonomy_samples WHERE taxonomy_id = ?)").run(naming.id, naming.id);
    const page = listCategorySamples(t.db, t.pid, naming.id, { pageSize: 3 });
    expect(page.total).toBe(naming.count);
    expect(page.samples).toHaveLength(3);
    expect(page.samples[0]).toMatchObject({ confidence: 0.99, path: "src/a.ts" });
    expect(page.samples[0].codeSnippet).toContain("+b");
    expect(page.samples[0].prNumber).toBeGreaterThan(0);
  });
});

describe("runSplit", () => {
  it("replaces a broad category with narrower ones, sending unplaced comments to Unclear", async () => {
    const t = seed();
    await runDiscovery(t.db, t.pid, new FakeLlm(roundRobin(["Quality", "Testing"])), cfg);
    const quality = getTaxonomy(t.db, t.pid).categories.find((c) => c.name === "Quality")!;
    const split = new FakeLlm((_r, ids) => ({
      categories: [
        { name: "Null safety", description: "Missing null checks.", comments: ids.slice(0, Math.floor(ids.length / 2)).map((id) => ({ id, confidence: 0.9 })) },
        { name: "Testing", description: "Collides with an existing name.", comments: ids.slice(Math.floor(ids.length / 2), -1).map((id) => ({ id, confidence: 0.8 })) },
      ],
      unclearIds: [],
    }));
    const r = await runSplit(t.db, t.pid, quality.id, split, cfg);
    expect(r.created).toEqual(["Null safety", "Testing 2"]); // collision resolved
    const after = getTaxonomy(t.db, t.pid);
    expect(after.categories.find((c) => c.name === "Quality")).toBeUndefined();
    expect(after.categories.find((c) => c.name === "Null safety")!.count + after.categories.find((c) => c.name === "Testing 2")!.count).toBe(quality.count - 1);
    expect(after.categories.find((c) => c.name === "Unclear")!.count).toBe(2 + 1); // 2 originally + the unplaced one
    expect(t.db.select().from(schema.llmCalls).all().map((c) => c.purpose)).toEqual(["taxonomy-discovery", "taxonomy-split"]);
  });

  it("refuses to split tiny categories or Unclear", async () => {
    const t = seed({ humans: 4, bots: 0, prs: 2 });
    await runDiscovery(t.db, t.pid, new FakeLlm((_r, ids) => ({ categories: [{ name: "Aaa", description: "Group a.", comments: ids.slice(0, 2).map((id) => ({ id, confidence: 1 })) }, { name: "Bbb", description: "Group b.", comments: ids.slice(2).map((id) => ({ id, confidence: 1 })) }], unclearIds: [] })), cfg);
    const v = getTaxonomy(t.db, t.pid);
    const llm = new FakeLlm(roundRobin(["x y", "z w"]));
    await expect(runSplit(t.db, t.pid, v.categories[0].id, llm, cfg)).rejects.toThrow(/too few/);
    await expect(runSplit(t.db, t.pid, v.categories.find((c) => c.isSystem)!.id, llm, cfg)).rejects.toThrow(/can't be split/);
    expect(llm.requests).toHaveLength(0);
  });
});

describe("startTaxonomyJob", () => {
  it("queues one job at a time and validates the request", () => {
    const t = seed();
    expect(startTaxonomyJob(t.db, t.pid, { mode: "discover" }, cfg).type).toBe("taxonomy");
    expect(() => startTaxonomyJob(t.db, t.pid, { mode: "discover" }, cfg)).toThrow(/already running/);
    t.db.update(schema.jobs).set({ status: "done" }).run();
    expect(() => startTaxonomyJob(t.db, t.pid, { mode: "split" }, cfg)).toThrow(/Choose a category/);
    expect(() => startTaxonomyJob(t.db, t.pid, { mode: "split", categoryId: 12345 }, cfg)).toThrow(/no longer exists/);
    createJob({ type: "extract", projectId: t.pid }, t.db);
    expect(() => startTaxonomyJob(t.db, t.pid, { mode: "discover" }, cfg)).toThrow(/import/i);
  });
});

describe("bot boilerplate cleanup", () => {
  it("removes hidden markers and 'Prompt for AI agents' blocks, even when truncated", async () => {
    const { stripHtmlComments, cleanSnippet } = await import("../../text");
    const body = '<!-- cubic:v=abc -->\n<!-- metadata:{"confidence":9} -->\nP2: Missing null check.\n\n<details>\n<summary>Prompt for AI agents</summary>\n\n```text\nCheck if this issue is valid\n```\n</details>\n\nThanks';
    expect(stripHtmlComments(body)).toBe("P2: Missing null check.\n\nThanks");
    const truncated = body.slice(0, body.indexOf("Check if") + 20); // cut inside the block, closing tag missing
    expect(stripHtmlComments(truncated)).toBe("P2: Missing null check.");
    expect(cleanSnippet("x".repeat(50), 10)).toBe("xxxxxxxxxx...");
    expect(stripHtmlComments("plain <details><summary>Other</summary>kept</details>")).toContain("kept"); // only the AI-prompt block is removed
  });
});
