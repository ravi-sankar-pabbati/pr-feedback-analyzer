import { describe, expect, it } from "vitest";
import { schema } from "../../db";
import { memoryDb } from "../../__tests__/helpers";
import { dashboard } from "../../metrics/queries";
import type { LlmConfig } from "../../llm/config";
import type { EmbedRequest, JsonRequest, JsonResult, LlmProvider } from "../../llm/types";
import { setManualLabels } from "../../explorer/service";
import { clusterVectors, fromBuffer, mostCentral, toBuffer } from "../algorithm";
import { getCluster, listClusters, topRepeatedMistakes } from "../queries";
import { buildDrafts, clusterState, embeddingText, estimateClustering, loadClusterInputs, resolveParams, runClustering } from "../service";

// ---- synthetic geometry: three topics are three directions in 8-d space, comments are small perturbations of them
const TOPICS: Record<string, number[]> = {
  errors: [1, 0, 0, 0, 0, 0, 0, 0],
  naming: [0, 1, 0, 0, 0, 0, 0, 0],
  tests: [0, 0, 1, 0, 0, 0, 0, 0],
};
const near = (topic: string, k: number) => TOPICS[topic].map((x, i) => x + (i === 7 ? 0.02 * k : 0.01 * ((k + i) % 3)));

describe("clusterVectors", () => {
  it("separates known groups and is deterministic", () => {
    const vecs = [
      ...[0, 1, 2, 3].map((k) => near("errors", k)),
      ...[0, 1, 2].map((k) => near("naming", k)),
      near("tests", 0),
    ];
    const groups = clusterVectors(vecs, 0.9);
    expect(groups.map((g) => g.length)).toEqual([4, 3, 1]);
    expect(groups[0].sort()).toEqual([0, 1, 2, 3]);
    expect(clusterVectors(vecs, 0.9)).toEqual(groups);
  });

  it("a stricter threshold splits groups, a looser one merges them", () => {
    const a = [1, 0.1, 0];
    const b = [1, 0.5, 0];
    expect(clusterVectors([a, b], 0.99)).toHaveLength(2);
    expect(clusterVectors([a, b], 0.9)).toHaveLength(1);
  });

  it("handles empty input and picks the most central member", () => {
    expect(clusterVectors([], 0.8)).toEqual([]);
    const vecs = [[1, 0], [0.9, 0.1], [0.8, 0.3], [0.95, 0.05]];
    expect(mostCentral(vecs, [0, 1, 2, 3])).toBe(1);
  });

  it("round-trips vectors through the BLOB encoding", () => {
    const v = [0.25, -1.5, 3];
    expect(Array.from(fromBuffer(toBuffer(v)))).toEqual(v);
  });
});

// ---- database fixture
function seed() {
  const { db } = memoryDb();
  const pid = db.insert(schema.projects).values({ repoUrl: "https://github.com/o/r", owner: "o", name: "r" }).returning().get().id;
  for (let n = 1; n <= 6; n++) db.insert(schema.prs).values({ id: 100 + n, projectId: pid, number: n, title: `PR ${n}`, author: "alice", authorType: "User", state: "merged", createdAt: "2026-01-01T00:00:00Z" }).run();
  for (const [i, name] of ["Error handling", "Style", "Testing", "Unclear"].entries()) db.insert(schema.taxonomy).values({ projectId: pid, name, isLocked: 1, position: i }).run();
  const comments: { id: number; topic: string }[] = [];
  let gid = 1;
  const add = (topic: string, category: string, pr: number, summary: string, extra: Partial<typeof schema.comments.$inferInsert> = {}) => {
    const c = db.insert(schema.comments).values({ githubId: gid++, projectId: pid, prId: 100 + pr, type: "review_comment", author: pr % 2 ? "bob" : "bot[bot]", authorType: pr % 2 ? "User" : "Bot", body: `${topic} body ${gid}`, createdAt: "2026-01-02T00:00:00Z", path: `src/${topic}/a.ts`, ...extra }).returning().get();
    db.insert(schema.commentAnalysis).values({ commentId: c.id, projectId: pid, isSubstantive: 1, isAiGenerated: pr % 2 ? 0 : 1, category, summary, severity: "medium", confidence: 0.9, model: "m", promptVersion: "classify@v2", analyzedAt: "2026-01-03T00:00:00Z" }).run();
    comments.push({ id: c.id, topic });
    return c;
  };
  // errors: 5 comments over 4 PRs; naming: 3 comments but ALL in one PR (fails the min-PR rule); tests: 2 comments (too small)
  [1, 2, 3, 4, 1].forEach((pr, k) => add("errors", "Error handling", pr, `Handle failure case ${k}`));
  [5, 5, 5].forEach((pr, k) => add("naming", "Style", pr, `Rename variable ${k}`));
  [1, 2].forEach((pr, k) => add("tests", "Testing", pr, `Add a test ${k}`));
  add("errors", "Unclear", 3, "Unclear thing"); // never clustered
  return { db, pid, comments };
}

/** Embeds by topic keyword in the text, so clustering outcomes are fully predictable. */
class TopicProvider implements LlmProvider {
  embedCalls = 0;
  embeddedTexts: string[] = [];
  naming: JsonRequest<unknown>[] = [];
  failNaming = false;
  async embed(req: EmbedRequest) {
    this.embedCalls++;
    this.embeddedTexts.push(...req.texts);
    const vectors = req.texts.map((t, k) => (t.includes("failure") ? near("errors", k) : t.includes("Rename") ? near("naming", k) : near("tests", k)));
    return { vectors, usage: { inputTokens: req.texts.length * 5 } };
  }
  async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
    this.naming.push(req as JsonRequest<unknown>);
    if (this.failNaming) throw new Error("boom");
    const idx = [...req.prompt.matchAll(/\[group (\d+)\]/g)].map((m) => Number(m[1]));
    const data = req.schema.parse({ clusters: idx.map((index) => ({ index, title: `Named group ${index}`, description: "Described." })) });
    return { data, usage: { inputTokens: 1000, outputTokens: 500, thinkingTokens: 300 }, model: req.model, attempts: 1 };
  }
}

const cfg: LlmConfig = {
  projectId: "p",
  location: "us-central1",
  models: { bulk: "gemini-2.5-flash", strong: "gemini-2.5-pro", embedding: "gemini-embedding-001" },
  credentials: { client_email: "e", private_key: "k" },
  credentialsSource: "path",
  clientEmail: "e",
};

const P = resolveParams({ threshold: 0.9, minSize: 3, minPrs: 2 });

describe("buildDrafts", () => {
  it("keeps only groups with enough comments AND enough distinct PRs, within a category", () => {
    const { db, pid } = seed();
    const inputs = loadClusterInputs(db, pid);
    expect(inputs.map((i) => i.category)).not.toContain("Unclear");
    const vectors = new Map(inputs.map((i, k) => [i.id, Float32Array.from(i.text.includes("failure") ? near("errors", k) : i.text.includes("Rename") ? near("naming", k) : near("tests", k))]));
    const drafts = buildDrafts(inputs, vectors, P);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ category: "Error handling", prCount: 4 });
    expect(drafts[0].memberIds).toHaveLength(5);
    // relaxing the PR rule lets the single-PR naming group through; relaxing size lets tests through
    expect(buildDrafts(inputs, vectors, resolveParams({ ...P, minPrs: 1 })).map((d) => d.category)).toEqual(["Error handling", "Style"]);
    expect(buildDrafts(inputs, vectors, resolveParams({ ...P, minSize: 2, minPrs: 1 })).map((d) => d.category).sort()).toEqual(["Error handling", "Style", "Testing"]);
  });

  it("never mixes categories even when comments look identical", () => {
    const inputs = [1, 2, 3].flatMap((k) => ["A", "B"].map((category, j) => ({ id: k * 10 + j, prId: k, category, text: "x", hash: "h" })));
    const vectors = new Map(inputs.map((i) => [i.id, Float32Array.from([1, 0, 0])]));
    const drafts = buildDrafts(inputs, vectors, resolveParams({ threshold: 0.9, minSize: 3, minPrs: 2 }));
    expect(drafts.map((d) => [d.category, d.memberIds.length])).toEqual([["A", 3], ["B", 3]]);
  });
});

describe("embeddingText", () => {
  it("prefers the summary, falls back to a cleaned body", () => {
    expect(embeddingText("  A summary ", "body")).toBe("A summary");
    expect(embeddingText(null, "Hello <!-- hidden -->   world")).toBe("Hello world");
  });
});

describe("runClustering", () => {
  it("embeds, groups, names, stores and sets cluster ids; counts match SQL", async () => {
    const { db, pid } = seed();
    const llm = new TopicProvider();
    const r = await runClustering(db, pid, llm, cfg, P);
    expect(r).toMatchObject({ eligible: 10, embedded: 10, clusters: 1, clustered: 5, namingFailures: 0 });
    expect(llm.naming[0].model).toBe(cfg.models.strong);

    const stored = db.select().from(schema.clusters).all();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ category: "Error handling", title: "Named group 0", occurrenceCount: 5, prCount: 4 });

    const sql = db.$client.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT c.pr_id) AS prs FROM comment_analysis a JOIN comments c ON c.id = a.comment_id WHERE a.cluster_id = ?").get(stored[0].id) as { n: number; prs: number };
    expect(sql).toEqual({ n: 5, prs: 4 });
    const [summary] = listClusters(db, pid);
    expect(summary).toMatchObject({ comments: 5, prs: 4, humanComments: 3, aiComments: 2 }); // PRs 1,3 human (1 twice), PRs 2,4 bot
    expect(summary.representative?.url).toContain("github.com/o/r");
    expect(db.$client.prepare("SELECT COUNT(*) AS n FROM comment_analysis WHERE cluster_id IS NOT NULL").get()).toEqual({ n: 5 });
  });

  it("is idempotent: a second run replaces clusters (no duplicates) and re-embeds nothing", async () => {
    const { db, pid } = seed();
    const llm = new TopicProvider();
    await runClustering(db, pid, llm, cfg, P);
    const calls = llm.embedCalls;
    const r2 = await runClustering(db, pid, llm, cfg, P);
    expect(llm.embedCalls).toBe(calls);
    expect(r2.embedded).toBe(0);
    expect(db.select().from(schema.clusters).all()).toHaveLength(1);
    expect(db.$client.prepare("SELECT COUNT(DISTINCT cluster_id) AS n FROM comment_analysis WHERE cluster_id IS NOT NULL").get()).toEqual({ n: 1 });
  });

  it("re-embeds only comments whose text changed", async () => {
    const { db, pid, comments } = seed();
    const llm = new TopicProvider();
    await runClustering(db, pid, llm, cfg, P);
    llm.embeddedTexts = [];
    db.$client.prepare("UPDATE comment_analysis SET summary = 'Handle failure case CHANGED' WHERE comment_id = ?").run(comments[0].id);
    await runClustering(db, pid, llm, cfg, P);
    expect(llm.embeddedTexts).toEqual(["Handle failure case CHANGED"]);
  });

  it("falls back to the typical comment as the title when naming fails", async () => {
    const { db, pid } = seed();
    const llm = new TopicProvider();
    llm.failNaming = true;
    const r = await runClustering(db, pid, llm, cfg, P);
    expect(r.namingFailures).toBe(1);
    const c = db.select().from(schema.clusters).get()!;
    expect(c.title).toMatch(/Handle failure case/);
    expect(c.description).toBeNull();
  });

  it("refuses to spend past the budget cap", async () => {
    const { db, pid } = seed();
    db.insert(schema.settings).values({ key: "budget.capUsd", value: "0.0000001", isSecret: 0 }).run();
    await expect(runClustering(db, pid, new TopicProvider(), cfg, P)).rejects.toThrow(/budget/i);
    expect(db.select().from(schema.clusters).all()).toHaveLength(0);
  });

  it("uses the corrected category, so a corrected comment joins a different category's groups", async () => {
    const { db, pid, comments } = seed();
    // moving three naming comments (single PR) into Error handling does not change that group's PR rule outcome
    setManualLabels(db, pid, [comments[5].id], "Error handling");
    const inputs = loadClusterInputs(db, pid);
    expect(inputs.find((i) => i.id === comments[5].id)?.category).toBe("Error handling");
  });
});

describe("read side", () => {
  it("returns breakdowns by area, PR and (opt-in) author, and feeds the dashboard widget", async () => {
    const { db, pid } = seed();
    await runClustering(db, pid, new TopicProvider(), cfg, P);
    const [c] = listClusters(db, pid);

    const d = getCluster(db, pid, c.id, { depth: 2 });
    expect(d.byArea).toEqual([{ area: "src/errors/", count: 5 }]);
    expect(d.prList.map((p) => [p.number, p.count]).sort()).toEqual([[1, 2], [2, 1], [3, 1], [4, 1]]);
    expect(d.byAuthor).toBeNull(); // authors are opt-in
    expect(d.examples.every((e) => e.author === null)).toBe(true);

    const withAuthors = getCluster(db, pid, c.id, { includeAuthors: true });
    expect(withAuthors.byAuthor?.map((a) => [a.author, a.count]).sort()).toEqual([["bob", 3], ["bot[bot]", 2]]);

    expect(topRepeatedMistakes(db, pid)).toEqual([{ id: c.id, title: "Named group 0", category: "Error handling", comments: 5, prs: 4 }]);
    expect(dashboard({ projectId: pid, excludeBotPrs: true }, db).repeatedMistakes).toHaveLength(1);
    expect(() => getCluster(db, pid, 9999)).toThrow(/doesn't exist/);
  });

  it("marks clusters stale when labels change after the run", async () => {
    const { db, pid } = seed();
    expect(clusterState(db, pid).stale).toBe(true); // never run
    const job = db.insert(schema.jobs).values({ type: "cluster", projectId: pid, status: "done", startedAt: "2026-02-01T00:00:00Z" }).returning().get();
    expect(job.id).toBeGreaterThan(0);
    expect(clusterState(db, pid).stale).toBe(false);
    db.$client.prepare("UPDATE comment_analysis SET analyzed_at = '2026-03-01T00:00:00Z' WHERE comment_id = 1").run();
    expect(clusterState(db, pid).stale).toBe(true);
  });

  it("takes the run time from the groups themselves, so it works without a job record", async () => {
    const { db, pid } = seed();
    await runClustering(db, pid, new TopicProvider(), cfg, P);
    expect(clusterState(db, pid)).toEqual({ clusters: 1, stale: false });
    db.$client.prepare("UPDATE comment_analysis SET analyzed_at = '2999-01-01T00:00:00Z' WHERE comment_id = 1").run();
    expect(clusterState(db, pid).stale).toBe(true);
  });

  it("estimates the cost, exact once embeddings are cached", async () => {
    const { db, pid } = seed();
    const first = estimateClustering(db, pid, P, cfg);
    expect(first).toMatchObject({ eligible: 10, toEmbed: 10, clustersExact: false });
    expect(first.costUsd).toBeGreaterThan(0);
    await runClustering(db, pid, new TopicProvider(), cfg, P);
    expect(estimateClustering(db, pid, P, cfg)).toMatchObject({ toEmbed: 0, clusters: 1, clustersExact: true });
  });
});

describe("resolveParams", () => {
  it("clamps nonsense to safe values", () => {
    expect(resolveParams({ threshold: 5, minSize: 0, minPrs: -3 })).toEqual({ threshold: 0.95, minSize: 2, minPrs: 1 });
    expect(resolveParams(null)).toEqual({ threshold: 0.4, minSize: 3, minPrs: 2 });
    expect(resolveParams({ threshold: NaN })).toMatchObject({ threshold: 0.4 });
  });
});
