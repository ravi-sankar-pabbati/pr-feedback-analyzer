import { eq } from "drizzle-orm";
import { getDb, schema, type Db } from "../db";
import { ApiError } from "../errors";
import { createJob, listJobs } from "../jobs/repo";
import type { JobRow } from "../jobs/types";
import { resolveLlmConfig, type LlmConfig } from "../llm/config";
import { costUsd, estimateTokens } from "../llm/pricing";
import type { LlmProvider } from "../llm/types";
import { assertWithinBudget, budgetStatus, priceOverrides, recordCall, type BudgetStatus } from "../llm/usage";
import {
  PROMPT_VERSIONS,
  UNCLEAR_NAME,
  buildDiscoveryPrompt,
  buildSplitPrompt,
  categorySetSchema,
  type CategorySet,
} from "./prompts";
import { cleanSnippet } from "../text";
import { countEligible, loadComments, sampleComments, type SampledComment } from "./sampling";

const { taxonomy, taxonomySamples } = schema;

export const SAMPLE_SIZE = 300;
/** Gemini 2.5 Pro "thinks" before answering; this is a typical amount, used only for the cost estimate. */
const THINKING_ESTIMATE: Record<string, number> = { pro: 13000, flash: 2500 };

export interface CategoryView {
  id: number;
  name: string;
  description: string | null;
  isSystem: boolean;
  source: "llm" | "user";
  /** Sampled comments placed in this category by discovery (what the editor shows as examples). */
  count: number;
}

export interface TaxonomyView {
  categories: CategoryView[];
  locked: boolean;
  /** Distinct comments the proposals are based on. */
  sampleSize: number;
}

function assertProject(db: Db, projectId: number) {
  const p = db.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.id, projectId)).get();
  if (!p) throw new ApiError("project_not_found", "That project no longer exists.", 404);
}

export function getTaxonomy(db: Db, projectId: number): TaxonomyView {
  const rows = db.$client
    .prepare(
      `SELECT t.id, t.name, t.description, t.is_system AS isSystem, t.source, t.is_locked AS locked,
              (SELECT COUNT(*) FROM taxonomy_samples s WHERE s.taxonomy_id = t.id) AS count
       FROM taxonomy t WHERE t.project_id = ? ORDER BY t.is_system, t.position, t.id`,
    )
    .all(projectId) as { id: number; name: string; description: string | null; isSystem: number; source: "llm" | "user"; locked: number; count: number }[];
  const sampleSize = (db.$client.prepare("SELECT COUNT(DISTINCT comment_id) AS n FROM taxonomy_samples WHERE project_id = ?").get(projectId) as { n: number }).n;
  return {
    categories: rows.map((r) => ({ id: r.id, name: r.name, description: r.description, isSystem: r.isSystem === 1, source: r.source, count: r.count })),
    locked: rows.length > 0 && rows.every((r) => r.locked === 1),
    sampleSize,
  };
}

function assertUnlocked(db: Db, projectId: number) {
  if (getTaxonomy(db, projectId).locked) {
    throw new ApiError("taxonomy_locked", "The taxonomy is locked. Unlock it to make changes (existing classifications will become stale).", 409);
  }
}

function getCategory(db: Db, projectId: number, id: number) {
  const row = db.select().from(taxonomy).where(eq(taxonomy.id, id)).get();
  if (!row || row.projectId !== projectId) throw new ApiError("category_not_found", "That category no longer exists.", 404);
  return row;
}

const clean = (name: string) => name.replace(/\s+/g, " ").trim();
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function assertNameFree(db: Db, projectId: number, name: string, exceptId?: number) {
  const clash = db.select().from(taxonomy).where(eq(taxonomy.projectId, projectId)).all().find((c) => c.id !== exceptId && sameName(c.name, name));
  if (clash) throw new ApiError("name_taken", `A category named "${clash.name}" already exists.`, 409);
}

// ------------------------------------------------------------------------- estimates

export interface TaxonomyEstimate {
  sampleSize: number;
  eligibleComments: number;
  model: string;
  inputTokens: number;
  /** Includes the model's hidden thinking tokens. */
  outputTokens: number;
  costUsd: number;
  budget: BudgetStatus;
  /** Always an estimate: Gemini's thinking length varies from run to run. */
  approximate: true;
}

type CallEstimate = Omit<TaxonomyEstimate, "sampleSize" | "eligibleComments">;

function estimateCall(db: Db, projectId: number, model: string, prompt: string, system: string, outputBase: number): CallEstimate {
  const inputTokens = estimateTokens(system + prompt);
  const thinking = model.includes("flash") ? THINKING_ESTIMATE.flash : THINKING_ESTIMATE.pro;
  const outputTokens = outputBase + thinking;
  const cost = costUsd(model, { inputTokens, outputTokens }, priceOverrides(db));
  return { model, inputTokens, outputTokens, costUsd: cost, budget: budgetStatus(db, projectId, cost), approximate: true };
}

export function estimateDiscovery(db: Db, projectId: number, cfg: LlmConfig = resolveLlmConfig(db)): TaxonomyEstimate {
  assertProject(db, projectId);
  const eligible = countEligible(db, projectId);
  if (eligible === 0) throw new ApiError("no_comments", "There are no comments to analyze yet. Import and filter the pull requests first.", 409);
  const samples = sampleComments(db, projectId, { size: SAMPLE_SIZE });
  const { system, prompt } = buildDiscoveryPrompt(samples, { useHints: true });
  return { sampleSize: samples.length, eligibleComments: eligible, ...estimateCall(db, projectId, cfg.models.strong, prompt, system, 700 + samples.length * 16) };
}

// ------------------------------------------------------------------------ persisting

interface Placement {
  name: string;
  description: string;
  comments: { id: number; confidence: number }[];
}

/** Keep only ids that were actually sampled, assign each comment at most once (first wins), and report what's left over. */
export function normalizePlacements(set: CategorySet, sampledIds: Set<number>): { placements: Placement[]; unclear: number[] } {
  const used = new Set<number>();
  const names = new Set<string>([UNCLEAR_NAME.toLowerCase()]);
  const placements: Placement[] = [];
  for (const cat of set.categories) {
    let name = clean(cat.name);
    if (!name || sameName(name, UNCLEAR_NAME)) {
      // The model reused the reserved name: its comments fall through to Unclear.
      continue;
    }
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${clean(cat.name)} ${n}`;
    names.add(name.toLowerCase());
    const comments: Placement["comments"] = [];
    for (const c of cat.comments) {
      if (!sampledIds.has(c.id) || used.has(c.id)) continue;
      used.add(c.id);
      comments.push({ id: c.id, confidence: c.confidence });
    }
    if (comments.length) placements.push({ name, description: cat.description.trim(), comments });
  }
  const unclear = [...sampledIds].filter((id) => !used.has(id));
  return { placements, unclear };
}

function ensureUnclear(db: Db, projectId: number): number {
  const existing = db.select().from(taxonomy).where(eq(taxonomy.projectId, projectId)).all().find((c) => c.isSystem === 1);
  if (existing) return existing.id;
  return db
    .insert(taxonomy)
    .values({
      projectId,
      name: UNCLEAR_NAME,
      description: "Ambiguous comments, or comments that lack the context to categorize.",
      isSystem: 1,
      source: "llm",
      position: 9999,
    })
    .returning()
    .get().id;
}

// ------------------------------------------------------------------------ discovery

export interface DiscoveryResult {
  categories: number;
  sampleSize: number;
  unclear: number;
  costUsd: number;
}

export async function runDiscovery(
  db: Db,
  projectId: number,
  provider: LlmProvider,
  cfg: LlmConfig = resolveLlmConfig(db),
  hooks: { beforeSave?: () => void; onStage?: (stage: "sampling" | "asking" | "saving") => void } = {},
): Promise<DiscoveryResult> {
  assertProject(db, projectId);
  assertUnlocked(db, projectId);
  hooks.onStage?.("sampling");
  const samples = sampleComments(db, projectId, { size: SAMPLE_SIZE });
  if (samples.length === 0) throw new ApiError("no_comments", "There are no comments to analyze yet. Import and filter the pull requests first.", 409);

  const { system, prompt } = buildDiscoveryPrompt(samples, { useHints: true });
  const est = estimateCall(db, projectId, cfg.models.strong, prompt, system, 700 + samples.length * 16);
  assertWithinBudget(db, projectId, est.costUsd);

  hooks.onStage?.("asking");
  const res = await provider.completeJson({
    model: cfg.models.strong,
    system,
    prompt,
    schema: categorySetSchema,
    maxOutputTokens: 32768,
    temperature: 0.2,
  });
  const cost = recordCall(db, { projectId, purpose: "taxonomy-discovery", model: res.model, promptVersion: PROMPT_VERSIONS.discovery, usage: res.usage });

  hooks.beforeSave?.();
  hooks.onStage?.("saving");
  const sampled = new Set(samples.map((s) => s.id));
  const { placements, unclear } = normalizePlacements(res.data, sampled);
  if (placements.length < 2) throw new ApiError("discovery_failed", "The model didn't return usable categories. Try again.", 502);

  db.transaction((tx) => {
    const t = tx as unknown as Db;
    // A fresh proposal replaces earlier (unlocked) proposals, including any manual edits.
    t.delete(taxonomy).where(eq(taxonomy.projectId, projectId)).run();
    placements.sort((a, b) => b.comments.length - a.comments.length);
    placements.forEach((p, i) => {
      const row = t.insert(taxonomy).values({ projectId, name: p.name, description: p.description, source: "llm", position: i }).returning().get();
      for (const c of p.comments) t.insert(taxonomySamples).values({ taxonomyId: row.id, commentId: c.id, projectId, confidence: c.confidence }).run();
    });
    const unclearId = ensureUnclear(t, projectId);
    for (const id of unclear) t.insert(taxonomySamples).values({ taxonomyId: unclearId, commentId: id, projectId, confidence: null }).run();
  });
  return { categories: placements.length, sampleSize: samples.length, unclear: unclear.length, costUsd: cost };
}

// ---------------------------------------------------------------------------- split

export async function runSplit(
  db: Db,
  projectId: number,
  categoryId: number,
  provider: LlmProvider,
  cfg: LlmConfig = resolveLlmConfig(db),
): Promise<{ created: string[]; costUsd: number }> {
  assertUnlocked(db, projectId);
  const cat = getCategory(db, projectId, categoryId);
  if (cat.isSystem) throw new ApiError("category_protected", "The Unclear category can't be split.", 409);
  const ids = (db.$client.prepare("SELECT comment_id AS id FROM taxonomy_samples WHERE taxonomy_id = ?").all(categoryId) as { id: number }[]).map((r) => r.id);
  if (ids.length < 6) throw new ApiError("too_few_examples", "This category has too few example comments to split. Add comments by re-running discovery.", 409);

  const samples = loadComments(db, projectId, ids);
  const { system, prompt } = buildSplitPrompt(cat, samples);
  const est = estimateCall(db, projectId, cfg.models.strong, prompt, system, 300 + samples.length * 16);
  assertWithinBudget(db, projectId, est.costUsd);

  const res = await provider.completeJson({ model: cfg.models.strong, system, prompt, schema: categorySetSchema, maxOutputTokens: 16384, temperature: 0.2 });
  const cost = recordCall(db, { projectId, purpose: "taxonomy-split", model: res.model, promptVersion: PROMPT_VERSIONS.split, usage: res.usage });

  const { placements } = normalizePlacements(res.data, new Set(ids));
  if (placements.length < 2) throw new ApiError("split_failed", "The model couldn't find a meaningful way to split this category.", 502);
  // New names must not collide with other existing categories (the one being replaced may keep its name).
  const taken = db.select().from(taxonomy).where(eq(taxonomy.projectId, projectId)).all().filter((c) => c.id !== categoryId);
  for (const p of placements) {
    const base = p.name;
    for (let n = 2; taken.some((c) => sameName(c.name, p.name)); n++) p.name = `${base} ${n}`;
    taken.push({ name: p.name } as (typeof taken)[number]);
  }

  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const unclearId = ensureUnclear(t, projectId);
    placements.forEach((p, i) => {
      const row = t.insert(taxonomy).values({ projectId, name: p.name, description: p.description, source: "llm", position: cat.position + i * 0.01 }).returning().get();
      for (const c of p.comments) t.insert(taxonomySamples).values({ taxonomyId: row.id, commentId: c.id, projectId, confidence: c.confidence }).run();
    });
    // Comments the model didn't place anywhere move to Unclear rather than vanishing.
    const placed = new Set(placements.flatMap((p) => p.comments.map((c) => c.id)));
    for (const id of ids.filter((i) => !placed.has(i))) {
      t.insert(taxonomySamples).values({ taxonomyId: unclearId, commentId: id, projectId, confidence: null }).onConflictDoNothing().run();
    }
    t.delete(taxonomy).where(eq(taxonomy.id, categoryId)).run();
  });
  return { created: placements.map((p) => p.name), costUsd: cost };
}

// --------------------------------------------------------------------------- editing

export function addCategory(db: Db, projectId: number, input: { name: string; description?: string | null }) {
  assertProject(db, projectId);
  assertUnlocked(db, projectId);
  const name = clean(input.name);
  if (name.length < 2) throw new ApiError("invalid_name", "Give the category a name of at least 2 characters.", 400);
  if (sameName(name, UNCLEAR_NAME)) throw new ApiError("name_taken", `"${UNCLEAR_NAME}" is reserved for ambiguous comments.`, 409);
  assertNameFree(db, projectId, name);
  const max = (db.$client.prepare("SELECT COALESCE(MAX(position), 0) AS m FROM taxonomy WHERE project_id = ? AND is_system = 0").get(projectId) as { m: number }).m;
  return db.insert(taxonomy).values({ projectId, name, description: input.description?.trim() || null, source: "user", position: max + 1 }).returning().get();
}

export function updateCategory(db: Db, projectId: number, id: number, patch: { name?: string; description?: string | null }) {
  assertUnlocked(db, projectId);
  const cat = getCategory(db, projectId, id);
  const set: Partial<typeof taxonomy.$inferInsert> = {};
  if (patch.name !== undefined) {
    const name = clean(patch.name);
    if (cat.isSystem && name !== cat.name) throw new ApiError("category_protected", `The "${UNCLEAR_NAME}" category can't be renamed.`, 409);
    if (name.length < 2) throw new ApiError("invalid_name", "Give the category a name of at least 2 characters.", 400);
    if (sameName(name, UNCLEAR_NAME) && !cat.isSystem) throw new ApiError("name_taken", `"${UNCLEAR_NAME}" is reserved for ambiguous comments.`, 409);
    assertNameFree(db, projectId, name, id);
    set.name = name;
  }
  if (patch.description !== undefined) set.description = patch.description?.trim() || null;
  if (Object.keys(set).length) db.update(taxonomy).set(set).where(eq(taxonomy.id, id)).run();
  // Corrections people made by hand follow the category when it is renamed.
  if (set.name && set.name !== cat.name) db.$client.prepare("UPDATE manual_labels SET category = ? WHERE project_id = ? AND category = ?").run(set.name, projectId, cat.name);
}

/** Delete a category; its example comments move to Unclear. */
export function deleteCategory(db: Db, projectId: number, id: number) {
  assertUnlocked(db, projectId);
  const cat = getCategory(db, projectId, id);
  if (cat.isSystem) throw new ApiError("category_protected", `The "${UNCLEAR_NAME}" category can't be deleted.`, 409);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const unclearId = ensureUnclear(t, projectId);
    db.$client
      .prepare("INSERT OR IGNORE INTO taxonomy_samples (taxonomy_id, comment_id, project_id, confidence) SELECT ?, comment_id, project_id, NULL FROM taxonomy_samples WHERE taxonomy_id = ?")
      .run(unclearId, id);
    t.delete(taxonomy).where(eq(taxonomy.id, id)).run();
    // A hand correction to a deleted category would point at nothing, so it moves to Unclear with the rest.
    db.$client.prepare("UPDATE manual_labels SET category = ? WHERE project_id = ? AND category = ?").run(UNCLEAR_NAME, projectId, cat.name);
  });
}

/** Fold `sourceId` into `targetId`: examples move across and the source category disappears. */
export function mergeCategories(db: Db, projectId: number, sourceId: number, targetId: number) {
  assertUnlocked(db, projectId);
  if (sourceId === targetId) throw new ApiError("invalid_merge", "Pick a different category to merge into.", 400);
  const source = getCategory(db, projectId, sourceId);
  const target = getCategory(db, projectId, targetId);
  if (source.isSystem) throw new ApiError("category_protected", `The "${UNCLEAR_NAME}" category can't be merged into another.`, 409);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    db.$client
      .prepare("INSERT OR IGNORE INTO taxonomy_samples (taxonomy_id, comment_id, project_id, confidence) SELECT ?, comment_id, project_id, confidence FROM taxonomy_samples WHERE taxonomy_id = ?")
      .run(targetId, sourceId);
    t.delete(taxonomy).where(eq(taxonomy.id, sourceId)).run();
    db.$client.prepare("UPDATE manual_labels SET category = ? WHERE project_id = ? AND category = ?").run(target.name, projectId, source.name);
  });
}

export function setLocked(db: Db, projectId: number, locked: boolean) {
  assertProject(db, projectId);
  const view = getTaxonomy(db, projectId);
  if (locked) {
    if (view.locked) return;
    if (view.categories.filter((c) => !c.isSystem).length < 2) {
      throw new ApiError("too_few_categories", "Create at least two categories before locking the taxonomy.", 409);
    }
    db.$client.transaction(() => {
      ensureUnclear(db, projectId); // the reserved bucket must exist before classification starts
      db.$client.prepare("UPDATE taxonomy SET is_locked = 1 WHERE project_id = ?").run(projectId);
    })();
  } else {
    db.$client.prepare("UPDATE taxonomy SET is_locked = 0 WHERE project_id = ?").run(projectId);
  }
}

// ------------------------------------------------------------------------- examples

export interface CategorySample {
  id: number;
  author: string | null;
  isBot: boolean;
  prNumber: number;
  path: string | null;
  line: number | null;
  body: string;
  /** Last lines of the diff hunk, as shown in the editor. */
  codeSnippet: string | null;
  confidence: number | null;
  htmlUrl: string | null;
}

export function listCategorySamples(db: Db, projectId: number, categoryId: number, opts: { page?: number; pageSize?: number } = {}) {
  getCategory(db, projectId, categoryId);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 10, 1), 50);
  const page = Math.max(opts.page ?? 1, 1);
  const total = (db.$client.prepare("SELECT COUNT(*) AS n FROM taxonomy_samples WHERE taxonomy_id = ?").get(categoryId) as { n: number }).n;
  const rows = db.$client
    .prepare(
      `SELECT c.id, c.author, c.path, c.line, c.body AS body, c.diff_hunk AS hunk, c.html_url AS url, s.confidence,
              p.number AS prNumber, COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) AS bot
       FROM taxonomy_samples s JOIN comments c ON c.id = s.comment_id JOIN prs p ON p.id = c.pr_id
       LEFT JOIN comment_analysis a ON a.comment_id = c.id
       WHERE s.taxonomy_id = ? ORDER BY COALESCE(s.confidence, 0) DESC, c.id LIMIT ? OFFSET ?`,
    )
    .all(categoryId, pageSize, (page - 1) * pageSize) as Record<string, unknown>[];
  const samples: CategorySample[] = rows.map((r) => ({
    id: r.id as number,
    author: (r.author as string | null) ?? null,
    isBot: r.bot === 1,
    prNumber: r.prNumber as number,
    path: (r.path as string | null) ?? null,
    line: (r.line as number | null) ?? null,
    body: cleanSnippet((r.body as string | null) ?? "", 700),
    codeSnippet: r.hunk ? String(r.hunk).split("\n").slice(-6).join("\n") : null,
    confidence: (r.confidence as number | null) ?? null,
    htmlUrl: (r.url as string | null) ?? null,
  }));
  return { samples, total, page, pageSize };
}

// ------------------------------------------------------------------------------ jobs

export type TaxonomyJobMode = "discover" | "split";

export function latestTaxonomyJob(projectId: number, db: Db = getDb()): JobRow | undefined {
  return listJobs({ projectId, limit: 30 }, db).find((j) => j.type === "taxonomy");
}

/** Queue discovery or a split. The caller must have shown the cost estimate and received confirmation. */
export function startTaxonomyJob(db: Db, projectId: number, payload: { mode: TaxonomyJobMode; categoryId?: number }, cfg?: LlmConfig): JobRow {
  assertProject(db, projectId);
  assertUnlocked(db, projectId);
  const active = listJobs({ projectId, statuses: ["queued", "running", "paused"], limit: 20 }, db);
  if (active.some((j) => j.type === "extract")) throw new ApiError("import_in_progress", "Wait for the import to finish first.", 409);
  if (active.some((j) => j.type === "taxonomy")) throw new ApiError("taxonomy_in_progress", "A taxonomy step is already running for this project.", 409);
  if (payload.mode === "split") {
    if (!payload.categoryId) throw new ApiError("invalid_request", "Choose a category to split.", 400);
    getCategory(db, projectId, payload.categoryId);
  } else {
    // Fails fast, before queueing, if the project is over budget or not configured.
    const est = estimateDiscovery(db, projectId, cfg);
    assertWithinBudget(db, projectId, est.costUsd);
  }
  return createJob({ type: "taxonomy", projectId, payload }, db);
}

export type { SampledComment };
