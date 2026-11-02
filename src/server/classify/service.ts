import { createHash } from "node:crypto";
import { getDb, type Db } from "../db";
import { ApiError } from "../errors";
import { categoryBreakdown } from "../metrics/queries";
import { createJob, listJobs } from "../jobs/repo";
import type { JobRow } from "../jobs/types";
import { resolveLlmConfig, type LlmConfig } from "../llm/config";
import { costUsd, estimateTokens } from "../llm/pricing";
import { LlmError, type LlmProvider } from "../llm/types";
import { assertWithinBudget, budgetStatus, priceOverrides, recordCall, type BudgetStatus } from "../llm/usage";
import { cleanSnippet } from "../text";
import { mulberry32 } from "../taxonomy/sampling";
import {
  CLASSIFY_PROMPT_VERSION,
  LOW_CONFIDENCE,
  UNCLEAR,
  buildClassifyPrompt,
  classifySchema,
  type ClassifyCategory,
  type ClassifyInput,
  type ClassifyResult,
} from "./prompts";

export const BATCH_SIZE = 10;
/** Batches in flight at once. Flash has generous quota; this keeps a 750-comment run to a few minutes. */
export const CONCURRENCY = 4;
/** Flash "thinking" allowance per call: enough to weigh ambiguous comments, small enough to stay cheap. */
export const THINKING_BUDGET = 1024;

// ------------------------------------------------------------------------- taxonomy

export interface LockedTaxonomy {
  categories: ClassifyCategory[];
  /** Fingerprint of names + descriptions. Any taxonomy edit changes it and makes existing labels stale. */
  hash: string;
}

export function taxonomyHash(categories: ClassifyCategory[]): string {
  const canonical = categories.map((c) => [c.name.trim().toLowerCase(), (c.description ?? "").trim()]).sort((a, b) => a[0].localeCompare(b[0]));
  return createHash("sha1").update(JSON.stringify(canonical)).digest("hex").slice(0, 12);
}

export function getLockedTaxonomy(db: Db, projectId: number): LockedTaxonomy {
  const rows = db.$client
    .prepare("SELECT name, description, is_locked AS locked, is_system AS sys FROM taxonomy WHERE project_id = ? ORDER BY is_system, position, id")
    .all(projectId) as { name: string; description: string | null; locked: number; sys: number }[];
  if (rows.length === 0 || rows.some((r) => r.locked !== 1)) {
    throw new ApiError("taxonomy_not_locked", "Lock the taxonomy before classifying, so counts stay comparable across runs.", 409);
  }
  const categories: ClassifyCategory[] = rows.map((r) => ({ name: r.name, description: r.description }));
  if (!categories.some((c) => c.name.toLowerCase() === UNCLEAR.toLowerCase())) categories.push({ name: UNCLEAR, description: "Ambiguous or lacking context." });
  return { categories, hash: taxonomyHash(categories) };
}

// ----------------------------------------------------------------------- pending work

interface PendingRow {
  id: number;
  prTitle: string | null;
  prNumber: number;
  author: string | null;
  bot: number;
  type: ClassifyInput["type"];
  path: string | null;
  line: number | null;
  body: string | null;
  diffHunk: string | null;
  parentBody: string | null;
}

const PENDING_FROM = `
  FROM comments c JOIN prs p ON p.id = c.pr_id JOIN comment_analysis a ON a.comment_id = c.id
  WHERE c.project_id = @projectId AND a.is_substantive = 1 AND TRIM(COALESCE(c.body, '')) <> ''`;
const NEEDS_LABEL = `(a.category IS NULL OR a.model IS NOT @model OR a.prompt_version IS NOT @promptVersion OR a.taxonomy_hash IS NOT @hash)`;

function counts(db: Db, projectId: number, model: string, hash: string) {
  const row = db.$client
    .prepare(
      `SELECT COUNT(*) AS eligible,
              COALESCE(SUM(NOT ${NEEDS_LABEL}), 0) AS current,
              COALESCE(SUM(a.category IS NOT NULL AND ${NEEDS_LABEL}), 0) AS stale
       ${PENDING_FROM}`,
    )
    .get({ projectId, model, promptVersion: CLASSIFY_PROMPT_VERSION, hash }) as { eligible: number; current: number; stale: number };
  return { eligible: row.eligible, current: row.current, stale: row.stale, pending: row.eligible - row.current };
}

export function pendingComments(db: Db, projectId: number, model: string, hash: string, limit?: number): ClassifyInput[] {
  const rows = db.$client
    .prepare(
      `SELECT c.id, p.title AS prTitle, p.number AS prNumber, c.author, c.type, c.path, c.line, c.body, c.diff_hunk AS diffHunk,
              COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) AS bot,
              (SELECT pc.body FROM comments pc WHERE pc.project_id = c.project_id AND pc.type = 'review_comment' AND pc.github_id = c.in_reply_to_id) AS parentBody
       ${PENDING_FROM} AND ${NEEDS_LABEL} ORDER BY c.id ${limit ? "LIMIT @limit" : ""}`,
    )
    .all({ projectId, model, promptVersion: CLASSIFY_PROMPT_VERSION, hash, ...(limit ? { limit } : {}) }) as PendingRow[];
  return rows.map((r) => ({
    id: r.id,
    prTitle: r.prTitle,
    prNumber: r.prNumber,
    author: r.author,
    isBot: r.bot === 1,
    type: r.type,
    path: r.path,
    line: r.line,
    body: r.body ?? "",
    diffHunk: r.diffHunk,
    parentBody: r.parentBody,
  }));
}

const chunk = <T>(items: T[], n: number): T[][] => Array.from({ length: Math.ceil(items.length / n) }, (_, i) => items.slice(i * n, (i + 1) * n));

// ----------------------------------------------------------------------------- estimate

export interface ClassifyEstimate {
  eligible: number;
  alreadyDone: number;
  /** Comments that will be sent in this run (after any scope limit). */
  toClassify: number;
  /** Pending comments left out by the scope limit. */
  leftOut: number;
  batches: number;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  budget: BudgetStatus;
  approximate: true;
}

function estimateFor(db: Db, projectId: number, cfg: LlmConfig, tax: LockedTaxonomy, pending: ClassifyInput[], c: ReturnType<typeof counts>): ClassifyEstimate {
  const batches = chunk(pending, BATCH_SIZE);
  let inputTokens = 0;
  for (const b of batches) {
    const { system, prompt } = buildClassifyPrompt(tax.categories, b);
    inputTokens += estimateTokens(system + prompt);
  }
  // Calibrated on a real run: ~75 output tokens per comment plus ~90% of the thinking allowance per call.
  const outputTokens = pending.length * 75 + Math.round(batches.length * THINKING_BUDGET * 0.9);
  const cost = costUsd(cfg.models.bulk, { inputTokens, outputTokens }, priceOverrides(db));
  return {
    eligible: c.eligible,
    alreadyDone: c.current,
    toClassify: pending.length,
    leftOut: c.pending - pending.length,
    batches: batches.length,
    model: cfg.models.bulk,
    inputTokens,
    outputTokens,
    costUsd: cost,
    budget: budgetStatus(db, projectId, cost),
    approximate: true,
  };
}

export function estimateClassification(db: Db, projectId: number, opts: { maxComments?: number | null } = {}, cfg: LlmConfig = resolveLlmConfig(db)): ClassifyEstimate {
  const tax = getLockedTaxonomy(db, projectId);
  const c = counts(db, projectId, cfg.models.bulk, tax.hash);
  if (c.eligible === 0) throw new ApiError("no_comments", "No comments are ready to classify. Run the filter step first.", 409);
  const pending = pendingComments(db, projectId, cfg.models.bulk, tax.hash, opts.maxComments ?? undefined);
  return estimateFor(db, projectId, cfg, tax, pending, c);
}

// --------------------------------------------------------------------------------- run

export interface ClassifyRunResult {
  classified: number;
  lowConfidence: number;
  failed: number;
  calls: number;
  costUsd: number;
  /** Set when the budget cap stopped the run; `remaining` comments are still unlabelled. */
  budgetPaused: boolean;
  remaining: number;
}

export interface ClassifyHooks {
  onProgress?: (done: number, total: number) => void;
  /** Called between waves of batches; throw to pause/cancel. */
  checkpoint?: () => void;
  onFailure?: (commentId: number, err: unknown) => void;
  log?: (level: "info" | "warn", message: string) => void;
}

/** Decide the stored category: trust confident answers, file the rest under Unclear and keep the guess as secondary. */
export function resolveLabel(r: Pick<ClassifyResult, "category" | "secondaryCategory" | "confidence">): { category: string; secondary: string | null; low: boolean } {
  const low = r.confidence < LOW_CONFIDENCE && r.category.toLowerCase() !== UNCLEAR.toLowerCase();
  if (low) return { category: UNCLEAR, secondary: r.category, low: true };
  const secondary = r.secondaryCategory && r.secondaryCategory !== r.category ? r.secondaryCategory : null;
  return { category: r.category, secondary, low: r.confidence < LOW_CONFIDENCE };
}

export async function runClassification(
  db: Db,
  projectId: number,
  provider: LlmProvider,
  cfg: LlmConfig = resolveLlmConfig(db),
  opts: { maxComments?: number | null } = {},
  hooks: ClassifyHooks = {},
): Promise<ClassifyRunResult> {
  const tax = getLockedTaxonomy(db, projectId);
  const model = cfg.models.bulk;
  const pending = pendingComments(db, projectId, model, tax.hash, opts.maxComments ?? undefined);
  const names = tax.categories.map((c) => c.name);
  const schema = classifySchema(names);
  const result: ClassifyRunResult = { classified: 0, lowConfidence: 0, failed: 0, calls: 0, costUsd: 0, budgetPaused: false, remaining: pending.length };

  const save = db.$client.prepare(
    `UPDATE comment_analysis SET category = @category, secondary_category = @secondary, severity = @severity, is_actionable = @actionable,
       summary = @summary, confidence = @confidence, model = @model, prompt_version = @promptVersion, taxonomy_hash = @hash,
       analyzed_at = @at, cluster_id = NULL
     WHERE comment_id = @id`,
  );

  /** One model call for up to BATCH_SIZE comments; returns the results the model actually produced for those ids. */
  async function ask(batch: ClassifyInput[]): Promise<Map<number, ClassifyResult>> {
    const { system, prompt } = buildClassifyPrompt(tax.categories, batch);
    const res = await provider.completeJson({ model, system, prompt, schema, maxOutputTokens: 8192, temperature: 0, thinkingBudget: THINKING_BUDGET });
    result.calls++;
    result.costUsd += recordCall(db, { projectId, purpose: "classify", model: res.model, promptVersion: CLASSIFY_PROMPT_VERSION, usage: res.usage });
    const wanted = new Set(batch.map((b) => b.id));
    const out = new Map<number, ClassifyResult>();
    for (const r of res.data.results) if (wanted.has(r.id) && !out.has(r.id)) out.set(r.id, r);
    return out;
  }

  /** Classify a batch; anything the batch answer lacks (or the whole batch if it failed validation) is retried one comment at a time. */
  async function classifyBatch(batch: ClassifyInput[]): Promise<Map<number, ClassifyResult>> {
    let got = new Map<number, ClassifyResult>();
    try {
      got = await ask(batch);
    } catch (err) {
      if (err instanceof LlmError && ["auth", "permission", "api_disabled", "model_not_found", "not_configured"].includes(err.kind)) throw err; // not worth retrying per comment
      hooks.log?.("warn", `A batch of ${batch.length} failed (${(err as Error).message}); retrying one comment at a time.`);
    }
    for (const c of batch.filter((b) => !got.has(b.id))) {
      try {
        const one = await ask([c]);
        const r = one.get(c.id);
        if (r) got.set(c.id, r);
        else throw new Error("The model returned no result for this comment.");
      } catch (err) {
        if (err instanceof LlmError && ["auth", "permission", "api_disabled", "model_not_found", "not_configured"].includes(err.kind)) throw err;
        result.failed++;
        hooks.onFailure?.(c.id, err);
      }
    }
    return got;
  }

  const batches = chunk(pending, BATCH_SIZE);
  const perBatchEstimate = (b: ClassifyInput[]) => {
    const { system, prompt } = buildClassifyPrompt(tax.categories, b);
    return costUsd(model, { inputTokens: estimateTokens(system + prompt), outputTokens: b.length * 75 + THINKING_BUDGET }, priceOverrides(db));
  };

  for (let i = 0; i < batches.length; i += CONCURRENCY) {
    hooks.checkpoint?.();
    const wave = batches.slice(i, i + CONCURRENCY);
    // Stop before spending past the cap; the job pauses and can be resumed after raising it.
    const waveCost = wave.reduce((s, b) => s + perBatchEstimate(b), 0);
    if (!budgetStatus(db, projectId, waveCost).withinBudget) {
      result.budgetPaused = true;
      break;
    }
    const answers = await Promise.all(wave.map(classifyBatch));
    const at = new Date().toISOString();
    db.$client.transaction(() => {
      for (const got of answers) {
        for (const [id, r] of got) {
          const label = resolveLabel(r);
          if (label.low) result.lowConfidence++;
          save.run({
            id,
            category: label.category,
            secondary: label.secondary,
            severity: r.severity,
            actionable: r.isActionable ? 1 : 0,
            summary: r.summary.trim(),
            confidence: r.confidence,
            model,
            promptVersion: CLASSIFY_PROMPT_VERSION,
            hash: tax.hash,
            at,
          });
          result.classified++;
        }
      }
    })();
    result.remaining = pending.length - result.classified - result.failed;
    hooks.onProgress?.(result.classified + result.failed, pending.length);
  }
  result.remaining = Math.max(0, pending.length - result.classified - result.failed);
  return result;
}

// ------------------------------------------------------------------------------ status

export interface ClassifyStatus {
  taxonomyLocked: boolean;
  eligible: number;
  /** Labelled with the current model, prompt and taxonomy. */
  current: number;
  /** Labelled, but under an older taxonomy/prompt/model. */
  stale: number;
  /** Not labelled yet. */
  unlabelled: number;
  lowConfidence: number;
  spentUsd: number;
  model: string | null;
  categories: ReturnType<typeof categoryBreakdown>["rows"];
}

export function getClassifyStatus(db: Db, projectId: number, model: string): ClassifyStatus {
  let hash = "";
  let locked = true;
  try {
    hash = getLockedTaxonomy(db, projectId).hash;
  } catch {
    locked = false;
  }
  const c = counts(db, projectId, model, hash);
  const low = db.$client
    .prepare("SELECT COUNT(*) AS n FROM comment_analysis WHERE project_id = ? AND category = ? AND secondary_category IS NOT NULL AND confidence < ?")
    .get(projectId, UNCLEAR, LOW_CONFIDENCE) as { n: number };
  const spent = db.$client.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS s FROM llm_calls WHERE project_id = ? AND purpose = 'classify'").get(projectId) as { s: number };
  return {
    taxonomyLocked: locked,
    eligible: c.eligible,
    current: locked ? c.current : 0,
    stale: locked ? c.stale : 0,
    unlabelled: locked ? c.pending - c.stale : c.eligible,
    lowConfidence: low.n,
    spentUsd: spent.s,
    model,
    categories: categoryBreakdown(db, { projectId, excludeBotPrs: true }).rows,
  };
}

// ------------------------------------------------------------------------------ job

const ACTIVE = ["queued", "running", "paused"] as const;

export function latestClassifyJob(projectId: number, db: Db = getDb()): JobRow | undefined {
  return listJobs({ projectId, limit: 30 }, db).find((j) => j.type === "classify");
}

/** Queue a classification run. The caller must have shown the cost estimate and received confirmation. */
export function startClassifyJob(db: Db, projectId: number, opts: { maxComments?: number | null } = {}, cfg?: LlmConfig): JobRow {
  const active = listJobs({ projectId, statuses: [...ACTIVE], limit: 20 }, db);
  if (active.some((j) => j.type === "extract")) throw new ApiError("import_in_progress", "Wait for the import to finish first.", 409);
  if (active.some((j) => j.type === "filter" || j.type === "taxonomy")) throw new ApiError("step_in_progress", "Wait for the filter/taxonomy step to finish first.", 409);
  if (active.some((j) => j.type === "classify")) throw new ApiError("classify_in_progress", "Classification is already running for this project.", 409);
  const est = estimateClassification(db, projectId, opts, cfg);
  if (est.toClassify === 0) throw new ApiError("nothing_to_do", "Every comment is already classified with the current taxonomy.", 409);
  assertWithinBudget(db, projectId, est.costUsd);
  return createJob({ type: "classify", projectId, payload: { maxComments: opts.maxComments ?? null } }, db);
}

// ------------------------------------------------------------------------- spot check

const csv = (v: unknown): string => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const SPOT_CHECK_HEADERS = [
  "comment_id", "pr_number", "author", "author_type", "comment_type", "path", "line", "category", "secondary_category", "severity",
  "is_actionable", "confidence", "summary", "comment", "code", "github_url", "your_category",
] as const;

/**
 * CSV of classified comments for manual validation (PRD B10): a seeded random sample, or the least-confident labels first.
 * The last column is blank for a reviewer to fill in; agreement is then easy to compute.
 */
export function spotCheckCsv(db: Db, projectId: number, opts: { count?: number; mode?: "random" | "low-confidence"; seed?: number } = {}): string {
  const count = Math.min(Math.max(opts.count ?? 100, 1), 1000);
  const rows = db.$client
    .prepare(
      `SELECT c.id, p.number AS prNumber, c.author, c.author_type AS authorType, c.type, c.path, c.line, c.body, c.diff_hunk AS hunk, c.html_url AS url,
              COALESCE(m.category, a.category) AS category, a.secondary_category AS secondary, a.severity, a.is_actionable AS actionable,
              a.confidence, a.summary
       FROM comment_analysis a JOIN comments c ON c.id = a.comment_id JOIN prs p ON p.id = c.pr_id LEFT JOIN manual_labels m ON m.comment_id = c.id
       WHERE a.project_id = ? AND a.category IS NOT NULL ${opts.mode === "low-confidence" ? "ORDER BY a.confidence ASC, (a.secondary_category IS NULL) ASC, c.id LIMIT ?" : "ORDER BY c.id"}`,
    )
    .all(...(opts.mode === "low-confidence" ? [projectId, count] : [projectId])) as Record<string, unknown>[];

  let picked = rows;
  if (opts.mode !== "low-confidence") {
    const rnd = mulberry32(opts.seed ?? projectId * 104729);
    picked = [...rows];
    for (let i = picked.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [picked[i], picked[j]] = [picked[j], picked[i]];
    }
    picked = picked.slice(0, count);
  }
  const lines = [SPOT_CHECK_HEADERS.join(",")];
  for (const r of picked) {
    lines.push(
      [
        r.id, r.prNumber, r.author, r.authorType, r.type, r.path, r.line, r.category, r.secondary, r.severity,
        r.actionable === null ? "" : r.actionable === 1 ? "yes" : "no", r.confidence === null ? "" : Number(r.confidence).toFixed(2), r.summary,
        cleanSnippet(String(r.body ?? ""), 1200), r.hunk ? String(r.hunk).split("\n").slice(-6).join("\n") : "", r.url, "",
      ]
        .map(csv)
        .join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}
