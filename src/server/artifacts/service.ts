import { zipSync, strToU8 } from "fflate";
import { getDb, type Db } from "../db";
import { ApiError } from "../errors";
import { createJob, listJobs } from "../jobs/repo";
import type { JobRow } from "../jobs/types";
import { resolveLlmConfig, type LlmConfig } from "../llm/config";
import { costUsd, estimateTokens } from "../llm/pricing";
import { LlmError, type LlmProvider } from "../llm/types";
import { assertWithinBudget, budgetStatus, priceOverrides, recordCall, type BudgetStatus } from "../llm/usage";
import {
  CHECKLIST_PROMPT_VERSION,
  REPORT_PROMPT_VERSION,
  buildChecklistPrompt,
  buildNarrativePrompt,
  categoriesCsv,
  checklistClusters,
  checklistSchema,
  clustersCsv,
  loadReportData,
  narrativeSchema,
  renderChecklist,
  renderReport,
} from "./documents";
import { categoryFacts, loadCategoryRows, pickEvidence, skillCategories, toEvidence, type EvidenceItem } from "./evidence";
import { SKILL_PROMPT_VERSION, buildSkillPrompt, renderSkill, skillSchema, skillSlug, validateSkillMarkdown } from "./skill";

export const EVIDENCE_PER_SKILL = 12;
const SKILL_CONCURRENCY = 3;
/** Hidden thinking tokens per skill call on the strong model, and visible output of a skill (calibrated on real runs). */
const SKILL_THINKING_ESTIMATE = 3500;
const SKILL_OUTPUT_ESTIMATE = 900;

export type ArtifactKind = "skill" | "checklist" | "report";
export interface ArtifactRef {
  kind: ArtifactKind;
  slug: string;
}

// ------------------------------------------------------------------------------ storage

export interface ArtifactRecord {
  id: number;
  kind: ArtifactKind;
  slug: string;
  version: number;
  content: string;
  source: "generated" | "edited";
  promptVersion: string | null;
  basedOnComments: number | null;
  validation: string[];
  generatedAt: string;
  editedAt: string | null;
}

interface Row {
  id: number;
  kind: ArtifactKind;
  slug: string;
  version: number;
  content: string;
  source: "generated" | "edited";
  prompt_version: string | null;
  based_on: number | null;
  validation: string | null;
  generated_at: string;
  edited_at: string | null;
}

const toRecord = (r: Row): ArtifactRecord => ({
  id: r.id,
  kind: r.kind,
  slug: r.slug,
  version: r.version,
  content: r.content,
  source: r.source,
  promptVersion: r.prompt_version,
  basedOnComments: r.based_on,
  validation: r.validation ? (JSON.parse(r.validation) as string[]) : [],
  generatedAt: r.generated_at,
  editedAt: r.edited_at,
});

const COLS = "id, kind, slug, version, content, source, prompt_version, based_on_comments AS based_on, validation, generated_at, edited_at";
/** Latest version of each file. */
const CURRENT = `SELECT ${COLS} FROM artifacts a WHERE project_id = ? AND version = (SELECT MAX(version) FROM artifacts b WHERE b.project_id = a.project_id AND b.kind = a.kind AND b.slug = a.slug)`;

/** Current version of every file: reports first, then skills A-Z. */
export function listArtifacts(db: Db, projectId: number): ArtifactRecord[] {
  const order: Record<ArtifactKind, number> = { report: 0, checklist: 1, skill: 2 };
  return (db.$client.prepare(CURRENT).all(projectId) as Row[]).map(toRecord).sort((a, b) => order[a.kind] - order[b.kind] || a.slug.localeCompare(b.slug));
}

export function getArtifact(db: Db, projectId: number, id: number): ArtifactRecord {
  const r = db.$client.prepare(`SELECT ${COLS} FROM artifacts WHERE project_id = ? AND id = ?`).get(projectId, id) as Row | undefined;
  if (!r) throw new ApiError("not_found", "That file doesn't exist in this project.", 404);
  return toRecord(r);
}

export function listVersions(db: Db, projectId: number, ref: ArtifactRef): ArtifactRecord[] {
  return (db.$client.prepare(`SELECT ${COLS} FROM artifacts WHERE project_id = ? AND kind = ? AND slug = ? ORDER BY version DESC`).all(projectId, ref.kind, ref.slug) as Row[]).map(toRecord);
}

export function currentVersion(db: Db, projectId: number, ref: ArtifactRef): ArtifactRecord | null {
  return listVersions(db, projectId, ref)[0] ?? null;
}

/** Append a new version. Earlier versions are never modified, so a regeneration can never destroy an edit. */
export function saveVersion(
  db: Db,
  input: { projectId: number; kind: ArtifactKind; slug: string; content: string; source: "generated" | "edited"; promptVersion?: string | null; basedOnComments?: number | null },
): ArtifactRecord {
  const raw = db.$client;
  const validation = input.kind === "skill" ? validateSkillMarkdown(input.content) : [];
  const now = new Date().toISOString();
  const id = raw.transaction(() => {
    const next = ((raw.prepare("SELECT MAX(version) AS v FROM artifacts WHERE project_id = ? AND kind = ? AND slug = ?").get(input.projectId, input.kind, input.slug) as { v: number | null }).v ?? 0) + 1;
    return Number(
      raw
        .prepare(
          "INSERT INTO artifacts (project_id, kind, slug, version, content, source, prompt_version, based_on_comments, validation, generated_at, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(input.projectId, input.kind, input.slug, next, input.content, input.source, input.promptVersion ?? null, input.basedOnComments ?? null, JSON.stringify(validation), now, input.source === "edited" ? now : null).lastInsertRowid,
    );
  })();
  return getArtifact(db, input.projectId, id);
}

/**
 * Save a person's edit as a new version. `baseVersion` is the version they started from; if a newer one exists (a
 * regeneration finished meanwhile) the save is refused rather than silently stacking on top of unseen content.
 */
export function saveEdit(db: Db, projectId: number, id: number, content: string, baseVersion: number): ArtifactRecord {
  const base = getArtifact(db, projectId, id);
  if (!content.trim()) throw new ApiError("empty_content", "A file can't be saved empty.", 400);
  if (content.length > 500_000) throw new ApiError("too_large", "That file is too large to save (limit 500,000 characters).", 400);
  const latest = currentVersion(db, projectId, base)!;
  if (latest.version !== baseVersion) {
    throw new ApiError("version_conflict", `This file changed while you were editing (it is now version ${latest.version}). Copy your text, reload, and apply your edit to the new version.`, 409);
  }
  return saveVersion(db, { projectId, kind: base.kind, slug: base.slug, content, source: "edited", promptVersion: base.promptVersion, basedOnComments: base.basedOnComments });
}

/** Make an older version current again by saving its content as a new version (history is never rewritten). */
export function restoreVersion(db: Db, projectId: number, id: number): ArtifactRecord {
  const old = getArtifact(db, projectId, id);
  const latest = currentVersion(db, projectId, old)!;
  if (latest.id === old.id) throw new ApiError("already_current", "That is already the current version.", 409);
  return saveVersion(db, { projectId, kind: old.kind, slug: old.slug, content: old.content, source: old.source, promptVersion: old.promptVersion, basedOnComments: old.basedOnComments });
}

// ------------------------------------------------------------------------------ files

export const filePath = (a: Pick<ArtifactRecord, "kind" | "slug">): string => (a.kind === "skill" ? `skills/${a.slug}/SKILL.md` : a.kind === "checklist" ? "CHECKLIST.md" : "REPORT.md");

/** Single-file download name (a skill is just SKILL.md inside its folder in the ZIP). */
export const downloadName = (a: Pick<ArtifactRecord, "kind" | "slug">): string => (a.kind === "skill" ? `${a.slug}.SKILL.md` : filePath(a));

export function buildZip(db: Db, projectId: number): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const all = listArtifacts(db, projectId);
  if (all.length === 0) throw new ApiError("nothing_generated", "Nothing has been generated yet.", 409);
  for (const a of all) files[filePath(a)] = strToU8(a.content);
  const project = db.$client.prepare("SELECT owner, name FROM projects WHERE id = ?").get(projectId) as { owner: string | null; name: string | null };
  const report = loadReportData(db, projectId, `${project.owner}/${project.name}`);
  files["tables/categories.csv"] = strToU8(categoriesCsv(report));
  files["tables/repeated-mistakes.csv"] = strToU8(clustersCsv(report.clusters));
  return zipSync(files, { level: 6 });
}

// ------------------------------------------------------------------------------ plan and estimate

export interface GenerationScope {
  /** Only this file; otherwise everything. */
  only?: ArtifactRef | null;
  /** Replace files whose current version a person edited. Off by default: those are skipped. */
  overwriteEdited?: boolean;
}

interface PlanItem {
  ref: ArtifactRef;
  label: string;
  /** For skills: the category. */
  category?: string;
}

function projectRepo(db: Db, projectId: number): string {
  const p = db.$client.prepare("SELECT owner, name, repo_url AS url FROM projects WHERE id = ?").get(projectId) as { owner: string | null; name: string | null; url: string } | undefined;
  if (!p) throw new ApiError("not_found", "Project not found.", 404);
  return p.owner && p.name ? `${p.owner}/${p.name}` : p.url;
}

export function planGeneration(db: Db, projectId: number, scope: GenerationScope = {}): PlanItem[] {
  const all: PlanItem[] = [
    ...skillCategories(db, projectId).map((c) => ({ ref: { kind: "skill" as const, slug: skillSlug(c.category) }, label: `${skillSlug(c.category)}/SKILL.md`, category: c.category })),
    { ref: { kind: "checklist", slug: "checklist" }, label: "CHECKLIST.md" },
    { ref: { kind: "report", slug: "report" }, label: "REPORT.md" },
  ];
  const only = scope.only;
  const plan = only ? all.filter((p) => p.ref.kind === only.kind && p.ref.slug === only.slug) : all;
  if (only && plan.length === 0) throw new ApiError("unknown_file", "That file can't be generated (its category no longer has enough comments).", 404);
  return plan;
}

export interface GenerationEstimate {
  files: number;
  skills: number;
  /** Files whose current version was edited by a person and will be skipped (or replaced if overwriting). */
  editedFiles: number;
  strongModel: string;
  bulkModel: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  budget: BudgetStatus;
  approximate: true;
}

function skillPrompt(db: Db, projectId: number, category: string) {
  const rows = loadCategoryRows(db, projectId, category);
  const facts = categoryFacts(db, projectId, category);
  const sizes = new Map(facts.clusters.map((c) => [c.id, c.comments]));
  const reps = new Set(facts.clusters.map((c) => c.representativeId).filter((x): x is number => x !== null));
  const evidence = pickEvidence(rows, sizes, reps, EVIDENCE_PER_SKILL).map(toEvidence);
  return { facts, evidence, ...buildSkillPrompt(facts, evidence) };
}

export function estimateGeneration(db: Db, projectId: number, scope: GenerationScope = {}, cfg: LlmConfig = resolveLlmConfig(db)): GenerationEstimate {
  const plan = planGeneration(db, projectId, scope);
  if (skillCategories(db, projectId).length === 0) throw new ApiError("no_comments", "There are no classified comments to write from yet. Run classification first.", 409);
  const prices = priceOverrides(db);
  let sIn = 0;
  let sOut = 0;
  let fIn = 0;
  let fOut = 0;
  let skills = 0;
  let edited = 0;
  for (const item of plan) {
    if (currentVersion(db, projectId, item.ref)?.source === "edited") edited++;
    if (item.ref.kind === "skill") {
      const { system, prompt } = skillPrompt(db, projectId, item.category!);
      sIn += estimateTokens(system + prompt);
      sOut += SKILL_OUTPUT_ESTIMATE + SKILL_THINKING_ESTIMATE;
      skills++;
    } else if (item.ref.kind === "checklist") {
      const { system, prompt } = buildChecklistPrompt(checklistClusters(db, projectId));
      fIn += estimateTokens(system + prompt);
      fOut += CHECKLIST_OUT_ESTIMATE;
    } else {
      fIn += 600;
      fOut += 400;
    }
  }
  const cost = costUsd(cfg.models.strong, { inputTokens: sIn, outputTokens: sOut }, prices) + costUsd(cfg.models.bulk, { inputTokens: fIn, outputTokens: fOut }, prices);
  return {
    files: plan.length,
    skills,
    editedFiles: edited,
    strongModel: cfg.models.strong,
    bulkModel: cfg.models.bulk,
    inputTokens: sIn + fIn,
    outputTokens: sOut + fOut,
    costUsd: cost,
    budget: budgetStatus(db, projectId, cost),
    approximate: true,
  };
}
const CHECKLIST_OUT_ESTIMATE = 1800;

// ------------------------------------------------------------------------------ run

export interface GenerationHooks {
  onProgress?: (done: number, total: number, current: string) => void;
  checkpoint?: () => void;
  log?: (level: "info" | "warn" | "error", message: string) => void;
}

export interface GenerationResult {
  generated: number;
  skippedEdited: number;
  failed: number;
  invalid: number;
  costUsd: number;
}

const FATAL = ["auth", "permission", "api_disabled", "model_not_found", "not_configured"];

export async function runGeneration(
  db: Db,
  projectId: number,
  provider: LlmProvider,
  cfg: LlmConfig = resolveLlmConfig(db),
  scope: GenerationScope = {},
  hooks: GenerationHooks = {},
): Promise<GenerationResult> {
  const plan = planGeneration(db, projectId, scope);
  const repo = projectRepo(db, projectId);
  const prices = priceOverrides(db);
  const result: GenerationResult = { generated: 0, skippedEdited: 0, failed: 0, invalid: 0, costUsd: 0 };
  let done = 0;
  hooks.onProgress?.(0, plan.length, "");

  const protectedByEdit = (item: PlanItem) => !scope.overwriteEdited && currentVersion(db, projectId, item.ref)?.source === "edited";
  const finish = (label: string) => hooks.onProgress?.(++done, plan.length, label);

  async function doSkill(item: PlanItem) {
    const { facts, evidence, system, prompt } = skillPrompt(db, projectId, item.category!);
    const est = costUsd(cfg.models.strong, { inputTokens: estimateTokens(system + prompt), outputTokens: SKILL_OUTPUT_ESTIMATE + SKILL_THINKING_ESTIMATE }, prices);
    assertWithinBudget(db, projectId, est);
    const res = await provider.completeJson({ model: cfg.models.strong, system, prompt, schema: skillSchema(evidence.map((e: EvidenceItem) => e.id)), maxOutputTokens: 8192, temperature: 0.2 });
    result.costUsd += recordCall(db, { projectId, purpose: "skill", model: res.model, promptVersion: SKILL_PROMPT_VERSION, usage: res.usage });
    const md = renderSkill(item.category!, facts, res.data, evidence);
    const saved = saveVersion(db, { projectId, kind: "skill", slug: item.ref.slug, content: md, source: "generated", promptVersion: SKILL_PROMPT_VERSION, basedOnComments: evidence.length });
    if (saved.validation.length) {
      result.invalid++;
      hooks.log?.("warn", `${item.label} was written but failed validation: ${saved.validation.join(" ")}`);
    }
    result.generated++;
  }

  async function doChecklist(item: PlanItem) {
    const clusters = checklistClusters(db, projectId);
    const checks = new Map<number, string>();
    if (clusters.length) {
      const { system, prompt } = buildChecklistPrompt(clusters);
      const est = costUsd(cfg.models.bulk, { inputTokens: estimateTokens(system + prompt), outputTokens: CHECKLIST_OUT_ESTIMATE }, prices);
      assertWithinBudget(db, projectId, est);
      try {
        const res = await provider.completeJson({ model: cfg.models.bulk, system, prompt, schema: checklistSchema, maxOutputTokens: 8192, temperature: 0, thinkingBudget: 0 });
        result.costUsd += recordCall(db, { projectId, purpose: "checklist", model: res.model, promptVersion: CHECKLIST_PROMPT_VERSION, usage: res.usage });
        for (const i of res.data.items) if (clusters.some((c) => c.id === i.id) && !checks.has(i.id)) checks.set(i.id, i.check);
      } catch (err) {
        if (err instanceof LlmError && FATAL.includes(err.kind)) throw err;
        hooks.log?.("warn", `Checklist wording failed (${(err as Error).message}); using the group titles instead.`);
      }
    }
    const comments = clusters.reduce((s, c) => s + c.comments, 0);
    saveVersion(db, { projectId, kind: "checklist", slug: item.ref.slug, content: renderChecklist(clusters, checks, repo), source: "generated", promptVersion: CHECKLIST_PROMPT_VERSION, basedOnComments: comments });
    result.generated++;
  }

  async function doReport(item: PlanItem) {
    const data = loadReportData(db, projectId, repo);
    let narrative: string | null = null;
    try {
      const { system, prompt } = buildNarrativePrompt(data);
      assertWithinBudget(db, projectId, costUsd(cfg.models.bulk, { inputTokens: estimateTokens(system + prompt), outputTokens: 500 }, prices));
      const res = await provider.completeJson({ model: cfg.models.bulk, system, prompt, schema: narrativeSchema, maxOutputTokens: 2048, temperature: 0.3, thinkingBudget: 0 });
      result.costUsd += recordCall(db, { projectId, purpose: "report", model: res.model, promptVersion: REPORT_PROMPT_VERSION, usage: res.usage });
      narrative = res.data.summary;
    } catch (err) {
      if (err instanceof LlmError && FATAL.includes(err.kind)) throw err;
      hooks.log?.("warn", `The report's summary paragraph was skipped (${(err as Error).message}); the tables are unaffected.`);
    }
    saveVersion(db, { projectId, kind: "report", slug: item.ref.slug, content: renderReport(data, narrative), source: "generated", promptVersion: REPORT_PROMPT_VERSION, basedOnComments: data.counts.total });
    result.generated++;
  }

  const todo: PlanItem[] = [];
  for (const item of plan) {
    if (protectedByEdit(item)) {
      result.skippedEdited++;
      hooks.log?.("warn", `Skipped ${item.label}: it has your edits. Regenerate it on its own to keep both versions.`);
      finish(item.label);
    } else todo.push(item);
  }

  // Skills in small parallel waves; the two documents after them.
  const skills = todo.filter((t) => t.ref.kind === "skill");
  for (let i = 0; i < skills.length; i += SKILL_CONCURRENCY) {
    hooks.checkpoint?.();
    const wave = skills.slice(i, i + SKILL_CONCURRENCY);
    const outcomes = await Promise.allSettled(wave.map((item) => doSkill(item)));
    outcomes.forEach((o, k) => {
      if (o.status === "rejected") {
        const err = o.reason;
        if ((err instanceof LlmError && FATAL.includes(err.kind)) || (err instanceof ApiError && err.code === "budget_exceeded")) throw err;
        result.failed++;
        hooks.log?.("error", `${wave[k].label} failed: ${(err as Error).message}`);
      }
      finish(wave[k].label);
    });
  }
  for (const item of todo.filter((t) => t.ref.kind !== "skill")) {
    hooks.checkpoint?.();
    try {
      await (item.ref.kind === "checklist" ? doChecklist(item) : doReport(item));
    } catch (err) {
      if ((err instanceof LlmError && FATAL.includes(err.kind)) || (err instanceof ApiError && err.code === "budget_exceeded")) throw err;
      result.failed++;
      hooks.log?.("error", `${item.label} failed: ${(err as Error).message}`);
    }
    finish(item.label);
  }
  return result;
}

// ------------------------------------------------------------------------------ job

const ACTIVE = ["queued", "running", "paused"] as const;

export function latestGenerateJob(projectId: number, db: Db = getDb()): JobRow | undefined {
  return listJobs({ projectId, limit: 50 }, db).find((j) => j.type === "generate");
}

export function startGenerateJob(db: Db, projectId: number, scope: GenerationScope = {}, cfg?: LlmConfig): JobRow {
  const active = listJobs({ projectId, statuses: [...ACTIVE], limit: 20 }, db);
  if (active.some((j) => ["extract", "filter", "taxonomy", "classify", "cluster"].includes(j.type))) throw new ApiError("step_in_progress", "Wait for the earlier step to finish first.", 409);
  if (active.some((j) => j.type === "generate")) throw new ApiError("generate_in_progress", "Generation is already running for this project.", 409);
  const est = estimateGeneration(db, projectId, scope, cfg);
  assertWithinBudget(db, projectId, est.costUsd);
  return createJob({ type: "generate", projectId, payload: { only: scope.only ?? null, overwriteEdited: scope.overwriteEdited ?? false } }, db);
}

/** Pipeline state for the Generate step: how many files exist. */
export function generateState(db: Db, projectId: number): { files: number } {
  return { files: (db.$client.prepare("SELECT COUNT(DISTINCT kind || '/' || slug) AS n FROM artifacts WHERE project_id = ?").get(projectId) as { n: number }).n };
}
