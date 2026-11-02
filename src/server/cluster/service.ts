import { createHash } from "node:crypto";
import { getDb, type Db } from "../db";
import { ApiError } from "../errors";
import { createJob, listJobs } from "../jobs/repo";
import type { JobRow } from "../jobs/types";
import { resolveLlmConfig, type LlmConfig } from "../llm/config";
import { costUsd, estimateTokens } from "../llm/pricing";
import type { LlmProvider } from "../llm/types";
import { LlmError } from "../llm/types";
import { assertWithinBudget, budgetStatus, priceOverrides, recordCall, type BudgetStatus } from "../llm/usage";
import { stripHtmlComments } from "../text";
import { clusterVectors, fromBuffer, mostCentral, toBuffer } from "./algorithm";
import { CLUSTER_PROMPT_VERSION, buildNamePrompt, nameSchema, type ClusterNameInput } from "./prompts";

/** Smaller vectors are plenty for short summaries and keep storage and maths cheap. */
export const EMBED_DIMENSIONS = 768;
const EMBED_CHUNK = 20;
// gemini-embedding takes one text per request; measured ~2 s per call and no slowdown up to 24 in parallel.
const EMBED_CONCURRENCY = 24;
/** Clusters named per model call, and summaries shown per cluster. */
export const NAME_BATCH = 5;
const SAMPLES_PER_CLUSTER = 8;
/** Hidden "thinking" tokens per naming call (measured: about $0.016 per call of 5 groups on Pro). */
const NAME_THINKING_ESTIMATE = 1500;

export interface ClusterParams {
  /**
   * Cosine similarity needed to join a group, 0.2-0.95, measured after removing what all the comments have in common
   * (see `center`). Higher = tighter groups, fewer comments covered.
   */
  threshold: number;
  /** A group needs at least this many comments... */
  minSize: number;
  /** ...from at least this many different pull requests, to count as a repeated mistake. */
  minPrs: number;
}
export const DEFAULT_PARAMS: ClusterParams = { threshold: 0.4, minSize: 3, minPrs: 2 };

export function resolveParams(input: Partial<ClusterParams> | null | undefined): ClusterParams {
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return {
    threshold: num(input?.threshold, 0.2, 0.95, DEFAULT_PARAMS.threshold),
    minSize: Math.round(num(input?.minSize, 2, 1000, DEFAULT_PARAMS.minSize)),
    minPrs: Math.round(num(input?.minPrs, 1, 1000, DEFAULT_PARAMS.minPrs)),
  };
}

// ---------------------------------------------------------------------------- input

export interface ClusterInput {
  id: number;
  prId: number;
  /** The label in effect (a manual correction wins over the model). */
  category: string;
  text: string;
  hash: string;
}

const sha = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

/** What gets embedded: the model's one-line summary (cleaner than raw comments), else the comment itself. */
export function embeddingText(summary: string | null, body: string | null): string {
  const s = (summary ?? "").trim();
  if (s) return s;
  return stripHtmlComments(body ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
}

/** Kept, labelled comments (Unclear is not a mistake type, so it is left out). */
export function loadClusterInputs(db: Db, projectId: number): ClusterInput[] {
  const rows = db.$client
    .prepare(
      `SELECT c.id, c.pr_id AS prId, COALESCE(m.category, a.category) AS category, a.summary, c.body
       FROM comments c JOIN comment_analysis a ON a.comment_id = c.id LEFT JOIN manual_labels m ON m.comment_id = c.id
       WHERE c.project_id = ? AND a.is_substantive = 1 AND TRIM(COALESCE(c.body, '')) <> ''
         AND COALESCE(m.category, a.category) IS NOT NULL AND COALESCE(m.category, a.category) <> 'Unclear'
       ORDER BY c.id`,
    )
    .all(projectId) as { id: number; prId: number; category: string; summary: string | null; body: string | null }[];
  return rows
    .map((r) => ({ id: r.id, prId: r.prId, category: r.category, text: embeddingText(r.summary, r.body) }))
    .filter((r) => r.text.length > 0)
    .map((r) => ({ ...r, hash: sha(r.text) }));
}

// ------------------------------------------------------------------------- embeddings

function loadCachedVectors(db: Db, projectId: number, model: string, inputs: ClusterInput[]): Map<number, Float32Array> {
  const rows = db.$client
    .prepare("SELECT comment_id AS id, text_hash AS hash, vector FROM comment_embeddings WHERE project_id = ? AND model = ?")
    .all(projectId, `${model}/${EMBED_DIMENSIONS}`) as { id: number; hash: string; vector: Buffer }[];
  const want = new Map(inputs.map((i) => [i.id, i.hash]));
  const out = new Map<number, Float32Array>();
  for (const r of rows) if (want.get(r.id) === r.hash) out.set(r.id, fromBuffer(r.vector));
  return out;
}

export function countMissingEmbeddings(db: Db, projectId: number, model: string, inputs: ClusterInput[]): ClusterInput[] {
  const have = loadCachedVectors(db, projectId, model, inputs);
  return inputs.filter((i) => !have.has(i.id));
}

export interface ClusterHooks {
  onProgress?: (done: number, total: number, phase: "embedding" | "naming") => void;
  checkpoint?: () => void;
  log?: (level: "info" | "warn" | "error", message: string) => void;
}

export async function ensureEmbeddings(
  db: Db,
  projectId: number,
  provider: LlmProvider,
  model: string,
  inputs: ClusterInput[],
  hooks: ClusterHooks,
): Promise<{ vectors: Map<number, Float32Array>; embedded: number; costUsd: number }> {
  const vectors = loadCachedVectors(db, projectId, model, inputs);
  const missing = inputs.filter((i) => !vectors.has(i.id));
  let cost = 0;
  if (missing.length) {
    const est = costUsd(model, { inputTokens: missing.reduce((s, m) => s + estimateTokens(m.text), 0), outputTokens: 0 }, priceOverrides(db));
    assertWithinBudget(db, projectId, est);
  }
  const save = db.$client.prepare(
    "INSERT INTO comment_embeddings (comment_id, project_id, model, text_hash, vector) VALUES (?, ?, ?, ?, ?) ON CONFLICT(comment_id) DO UPDATE SET model = excluded.model, text_hash = excluded.text_hash, vector = excluded.vector",
  );
  const chunks: ClusterInput[][] = [];
  const chunkSize = model.startsWith("gemini-embedding") ? 1 : EMBED_CHUNK;
  for (let i = 0; i < missing.length; i += chunkSize) chunks.push(missing.slice(i, i + chunkSize));
  let done = 0;
  hooks.onProgress?.(0, missing.length, "embedding");
  for (let i = 0; i < chunks.length; i += EMBED_CONCURRENCY) {
    hooks.checkpoint?.();
    const wave = chunks.slice(i, i + EMBED_CONCURRENCY);
    const answers = await Promise.all(
      wave.map(async (chunkItems) => {
        const r = await provider.embed({ model, texts: chunkItems.map((c) => c.text), taskType: "CLUSTERING", dimensions: EMBED_DIMENSIONS });
        if (r.vectors.length !== chunkItems.length) throw new LlmError("invalid_output", "The embedding service returned the wrong number of vectors.");
        return { chunkItems, r };
      }),
    );
    db.$client.transaction(() => {
      for (const { chunkItems, r } of answers) {
        cost += recordCall(db, { projectId, purpose: "embed", model, usage: { inputTokens: r.usage.inputTokens, outputTokens: 0 } });
        chunkItems.forEach((c, j) => {
          save.run(c.id, projectId, `${model}/${EMBED_DIMENSIONS}`, c.hash, toBuffer(r.vectors[j]));
          vectors.set(c.id, Float32Array.from(r.vectors[j]));
        });
      }
    })();
    done += answers.reduce((s, a) => s + a.chunkItems.length, 0);
    hooks.onProgress?.(done, missing.length, "embedding");
  }
  return { vectors, embedded: missing.length, costUsd: cost };
}

// ------------------------------------------------------------------------- grouping

export interface ClusterDraft {
  category: string;
  memberIds: number[];
  prCount: number;
  /** The comment closest to the group's centre. */
  representativeId: number;
}

/**
 * Embeddings of short English review summaries are all very alike (raw cosine is 0.8+ even for unrelated comments, which
 * lumps a whole category into one blob). Subtracting the mean vector removes that shared component so similarity reflects
 * what is actually specific to each comment. A vector that is identical to the mean is kept as it was.
 */
export function center(vectors: Float32Array[]): Float32Array[] {
  if (vectors.length === 0) return [];
  const mean = new Float32Array(vectors[0].length);
  for (const v of vectors) for (let k = 0; k < mean.length; k++) mean[k] += v[k] / vectors.length;
  return vectors.map((v) => {
    const c = Float32Array.from(v, (x, k) => x - mean[k]);
    return c.some((x) => Math.abs(x) > 1e-6) ? c : v;
  });
}

/** Group within each category, then keep only groups big enough and spread over enough pull requests. Pure. */
export function buildDrafts(inputs: ClusterInput[], vectors: Map<number, Float32Array>, params: ClusterParams): ClusterDraft[] {
  const usable = inputs.filter((i) => vectors.has(i.id));
  const centered = new Map<number, Float32Array>();
  center(usable.map((i) => vectors.get(i.id)!)).forEach((v, k) => centered.set(usable[k].id, v));

  const byCategory = new Map<string, ClusterInput[]>();
  for (const i of usable) byCategory.set(i.category, [...(byCategory.get(i.category) ?? []), i]);

  const drafts: ClusterDraft[] = [];
  for (const [category, items] of [...byCategory].sort((a, b) => a[0].localeCompare(b[0]))) {
    const vecs = items.map((i) => centered.get(i.id)!);
    for (const group of clusterVectors(vecs, params.threshold)) {
      if (group.length < params.minSize) continue;
      const prs = new Set(group.map((g) => items[g].prId));
      if (prs.size < params.minPrs) continue;
      drafts.push({ category, memberIds: group.map((g) => items[g].id), prCount: prs.size, representativeId: items[mostCentral(vecs, group)].id });
    }
  }
  return drafts.sort((a, b) => b.memberIds.length - a.memberIds.length || b.prCount - a.prCount || a.representativeId - b.representativeId);
}

// -------------------------------------------------------------------------- estimate

export interface ClusterEstimate {
  eligible: number;
  /** Comments whose embedding is not cached yet. */
  toEmbed: number;
  /** Groups that will be named (exact when every embedding is cached, otherwise a guess). */
  clusters: number;
  clustersExact: boolean;
  embeddingModel: string;
  namingModel: string;
  costUsd: number;
  embeddingCostUsd: number;
  namingCostUsd: number;
  budget: BudgetStatus;
  approximate: true;
}

export function estimateClustering(db: Db, projectId: number, rawParams?: Partial<ClusterParams>, cfg: LlmConfig = resolveLlmConfig(db)): ClusterEstimate {
  const params = resolveParams(rawParams);
  const inputs = loadClusterInputs(db, projectId);
  if (inputs.length === 0) throw new ApiError("no_comments", "There are no classified comments to group yet. Run classification first.", 409);
  const emb = cfg.models.embedding;
  const cached = loadCachedVectors(db, projectId, emb, inputs);
  const missing = inputs.filter((i) => !cached.has(i.id));
  const exact = missing.length === 0;
  const clusters = exact ? buildDrafts(inputs, cached, params).length : Math.max(1, Math.round(inputs.length / 15));

  const prices = priceOverrides(db);
  const embeddingCostUsd = costUsd(emb, { inputTokens: missing.reduce((s, m) => s + estimateTokens(m.text), 0), outputTokens: 0 }, prices);
  const calls = Math.ceil(clusters / NAME_BATCH);
  const perCallIn = estimateTokens(buildNamePrompt(Array.from({ length: NAME_BATCH }, (_, i) => ({ index: i, category: "Category name", size: 10, prCount: 5, samples: Array(SAMPLES_PER_CLUSTER).fill("A typical one-line summary of a review comment of about twenty words.") }))).prompt) + 100;
  const namingCostUsd = costUsd(cfg.models.strong, { inputTokens: calls * perCallIn, outputTokens: calls * (NAME_BATCH * 90 + NAME_THINKING_ESTIMATE) }, prices);
  const total = embeddingCostUsd + namingCostUsd;
  return {
    eligible: inputs.length,
    toEmbed: missing.length,
    clusters,
    clustersExact: exact,
    embeddingModel: emb,
    namingModel: cfg.models.strong,
    costUsd: total,
    embeddingCostUsd,
    namingCostUsd,
    budget: budgetStatus(db, projectId, total),
    approximate: true,
  };
}

// ------------------------------------------------------------------------------ run

export interface ClusterRunResult {
  eligible: number;
  embedded: number;
  clusters: number;
  clustered: number;
  namingFailures: number;
  costUsd: number;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Embed (cached), group, name the groups, and replace the project's clusters. Re-running never duplicates anything. */
export async function runClustering(
  db: Db,
  projectId: number,
  provider: LlmProvider,
  cfg: LlmConfig = resolveLlmConfig(db),
  rawParams?: Partial<ClusterParams>,
  hooks: ClusterHooks = {},
): Promise<ClusterRunResult> {
  const params = resolveParams(rawParams);
  const inputs = loadClusterInputs(db, projectId);
  if (inputs.length === 0) throw new ApiError("no_comments", "There are no classified comments to group yet. Run classification first.", 409);

  const emb = await ensureEmbeddings(db, projectId, provider, cfg.models.embedding, inputs, hooks);
  hooks.checkpoint?.();
  const drafts = buildDrafts(inputs, emb.vectors, params);
  hooks.log?.("info", `Found ${drafts.length} groups of at least ${params.minSize} similar comments across ${params.minPrs}+ pull requests (similarity ${params.threshold}).`);

  const text = new Map(inputs.map((i) => [i.id, i.text]));
  const result: ClusterRunResult = { eligible: inputs.length, embedded: emb.embedded, clusters: drafts.length, clustered: 0, namingFailures: 0, costUsd: emb.costUsd };

  // Name the groups, a few per call.
  const names = new Map<number, { title: string; description: string }>();
  const batches: number[][] = [];
  for (let i = 0; i < drafts.length; i += NAME_BATCH) batches.push(drafts.slice(i, i + NAME_BATCH).map((_, j) => i + j));
  hooks.onProgress?.(0, drafts.length, "naming");
  let named = 0;
  for (const batch of batches) {
    hooks.checkpoint?.();
    const groups: ClusterNameInput[] = batch.map((di, j) => {
      const d = drafts[di];
      // most typical first, then an even spread over the rest
      const rest = d.memberIds.filter((m) => m !== d.representativeId);
      const step = Math.max(1, Math.floor(rest.length / (SAMPLES_PER_CLUSTER - 1)));
      const picks = [d.representativeId, ...rest.filter((_, k) => k % step === 0)].slice(0, SAMPLES_PER_CLUSTER);
      return { index: j, category: d.category, size: d.memberIds.length, prCount: d.prCount, samples: picks.map((p) => clip(text.get(p) ?? "", 240)) };
    });
    const { system, prompt } = buildNamePrompt(groups);
    const callEst = costUsd(cfg.models.strong, { inputTokens: estimateTokens(system + prompt), outputTokens: NAME_BATCH * 90 + NAME_THINKING_ESTIMATE }, priceOverrides(db));
    assertWithinBudget(db, projectId, callEst); // embeddings are cached, so raising the cap and re-running only redoes the naming
    try {
      const res = await provider.completeJson({ model: cfg.models.strong, system, prompt, schema: nameSchema, maxOutputTokens: 8192, temperature: 0 });
      result.costUsd += recordCall(db, { projectId, purpose: "cluster-name", model: res.model, promptVersion: CLUSTER_PROMPT_VERSION, usage: res.usage });
      for (const r of res.data.clusters) {
        const di = batch[r.index];
        if (di !== undefined && !names.has(di)) names.set(di, { title: r.title.trim(), description: r.description.trim() });
      }
    } catch (err) {
      if (err instanceof LlmError && ["auth", "permission", "api_disabled", "model_not_found", "not_configured"].includes(err.kind)) throw err;
      hooks.log?.("warn", `Naming ${batch.length} groups failed (${(err as Error).message}); using the most typical comment as the title.`);
    }
    named += batch.length;
    hooks.onProgress?.(named, drafts.length, "naming");
  }

  // Replace the project's clusters in one transaction.
  const raw = db.$client;
  const insert = raw.prepare(
    "INSERT INTO clusters (project_id, category, title, description, representative_comment_id, occurrence_count, pr_count) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const setMember = raw.prepare("UPDATE comment_analysis SET cluster_id = ? WHERE comment_id = ?");
  raw.transaction(() => {
    raw.prepare("UPDATE comment_analysis SET cluster_id = NULL WHERE project_id = ?").run(projectId);
    raw.prepare("DELETE FROM clusters WHERE project_id = ?").run(projectId);
    drafts.forEach((d, i) => {
      const n = names.get(i);
      if (!n) result.namingFailures++;
      const title = n?.title ?? clip(text.get(d.representativeId) ?? d.category, 90);
      const id = Number(insert.run(projectId, d.category, title, n?.description ?? null, d.representativeId, d.memberIds.length, d.prCount).lastInsertRowid);
      for (const m of d.memberIds) setMember.run(id, m);
      result.clustered += d.memberIds.length;
    });
  })();
  return result;
}

// -------------------------------------------------------------------------------- job

const ACTIVE = ["queued", "running", "paused"] as const;

export function latestClusterJob(projectId: number, db: Db = getDb()): JobRow | undefined {
  return listJobs({ projectId, limit: 40 }, db).find((j) => j.type === "cluster");
}

export function startClusterJob(db: Db, projectId: number, rawParams?: Partial<ClusterParams>, cfg?: LlmConfig): JobRow {
  const active = listJobs({ projectId, statuses: [...ACTIVE], limit: 20 }, db);
  if (active.some((j) => ["extract", "filter", "taxonomy", "classify"].includes(j.type))) throw new ApiError("step_in_progress", "Wait for the earlier step to finish first.", 409);
  if (active.some((j) => j.type === "cluster")) throw new ApiError("cluster_in_progress", "Grouping is already running for this project.", 409);
  const est = estimateClustering(db, projectId, rawParams, cfg);
  assertWithinBudget(db, projectId, est.costUsd);
  return createJob({ type: "cluster", projectId, payload: { params: resolveParams(rawParams) } }, db);
}

/**
 * Clusters are stale once any comment was relabelled after the last grouping run. The run time is taken from the groups
 * themselves (so it does not depend on the jobs table), or from the last finished job when the run found no groups.
 */
export function clusterState(db: Db, projectId: number): { clusters: number; stale: boolean } {
  const k = db.$client.prepare("SELECT COUNT(*) AS n, MAX(created_at) AS at FROM clusters WHERE project_id = ?").get(projectId) as { n: number; at: string | null };
  const job = latestClusterJob(projectId, db);
  const ranAt = k.n > 0 ? k.at : job?.status === "done" ? job.startedAt : null;
  if (!ranAt) return { clusters: k.n, stale: true };
  const last = (db.$client.prepare("SELECT MAX(analyzed_at) AS t FROM comment_analysis WHERE project_id = ?").get(projectId) as { t: string | null }).t;
  return { clusters: k.n, stale: !!last && last > ranAt };
}
