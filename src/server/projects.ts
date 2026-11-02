import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "./db";
import { ApiError } from "./errors";
import { GithubClient } from "./github/client";
import { estimateImport, type ImportEstimate } from "./github/estimate";
import { parseRepoUrl } from "./github/repo-url";
import { repoInfo } from "./github/schemas";
import { countPrs, getSyncState } from "./github/store";
import { latestFilterJob } from "./filter/service";
import { getLockedTaxonomy } from "./classify/service";
import { clusterState, latestClusterJob } from "./cluster/service";
import { generateState, latestGenerateJob } from "./artifacts/service";
import { latestClassifyJob } from "./classify/service";
import { CLASSIFY_PROMPT_VERSION } from "./classify/prompts";
import { bulkModelName } from "./llm/config";
import { getTaxonomy, latestTaxonomyJob } from "./taxonomy/service";
import { computePipeline } from "./pipeline";
import { createJob, listJobs } from "./jobs/repo";
import type { JobRow } from "./jobs/types";
import { toJobView } from "./jobs/view";
import { getSecret } from "./settings";

const { projects, comments } = schema;

export function makeGithubClient(db: Db = getDb()): GithubClient {
  return new GithubClient({ token: getSecret("github.token", db) });
}

export const importFiltersSchema = z.object({
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/, "Use a date like 2026-01-31").nullish(),
  maxPrs: z.number().int().min(1).max(10000).nullish(),
  baseBranch: z.string().trim().min(1).nullish(),
});

export const importRequestSchema = z.object({
  filters: importFiltersSchema.default({}),
  enrich: z.boolean().default(false),
  mode: z.enum(["import", "sync"]).optional(),
  estimatedCalls: z.number().int().nonnegative().optional(),
});
export type ImportRequest = z.infer<typeof importRequestSchema>;

/** Validate the URL, confirm the repo exists and is public (1 API call), and create the project. */
export async function createProject(url: string, db: Db = getDb(), client: GithubClient = makeGithubClient(db)) {
  const ref = parseRepoUrl(url);
  const existing = db.select().from(projects).where(eq(projects.repoUrl, ref.url)).get();
  if (existing) throw new ApiError("project_exists", `${ref.owner}/${ref.repo} is already a project.`, 409);

  const res = await client.get(`/repos/${ref.owner}/${ref.repo}`);
  const info = repoInfo.parse(res.data);
  if (info.private && !client.authenticated) {
    throw new ApiError("repo_private", "Repository not found or is private. Private repositories need a GitHub token.", 404);
  }
  return db
    .insert(projects)
    .values({
      repoUrl: ref.url,
      owner: ref.owner,
      name: ref.repo,
      authMode: client.authenticated ? "token" : "anonymous",
      pipelineState: {},
    })
    .returning()
    .get();
}

export function getProject(id: number, db: Db = getDb()) {
  const project = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!project) throw new ApiError("project_not_found", "That project no longer exists.", 404);
  return project;
}

export function listProjects(db: Db = getDb()) {
  return db
    .select({
      id: projects.id,
      repoUrl: projects.repoUrl,
      owner: projects.owner,
      name: projects.name,
      createdAt: projects.createdAt,
      authMode: projects.authMode,
      isEnriched: projects.isEnriched,
      pipelineState: projects.pipelineState,
      prCount: sql<number>`(SELECT count(*) FROM prs WHERE prs.project_id = projects.id)`,
      commentCount: sql<number>`(SELECT count(*) FROM comments WHERE comments.project_id = projects.id)`,
      lastSyncedAt: sql<string | null>`(SELECT last_synced_at FROM sync_state WHERE sync_state.project_id = projects.id)`,
      importStatus: sql<string | null>`(SELECT j.status FROM jobs j WHERE j.project_id = projects.id AND j.type = 'extract' ORDER BY j.id DESC LIMIT 1)`,
    })
    .from(projects)
    .orderBy(desc(projects.id))
    .all();
}

export function deleteProject(id: number, db: Db = getDb()) {
  const active = listJobs({ projectId: id, statuses: ["queued", "running"], limit: 1 }, db);
  if (active.length) throw new ApiError("project_busy", "Cancel the running job before deleting this project.", 409);
  db.delete(projects).where(eq(projects.id, id)).run();
}

export async function estimateForProject(
  projectId: number,
  req: Pick<ImportRequest, "filters" | "enrich">,
  db: Db = getDb(),
  client: GithubClient = makeGithubClient(db),
): Promise<ImportEstimate> {
  const project = getProject(projectId, db);
  return estimateImport(client, { owner: project.owner!, repo: project.name!, url: project.repoUrl }, req.filters, req.enrich);
}

/** Queue an extract job. Re-uses the sync path automatically when the project has been imported before. */
export function startImport(projectId: number, req: ImportRequest, db: Db = getDb()): JobRow {
  getProject(projectId, db);
  const active = listJobs({ projectId, statuses: ["queued", "running", "paused"], limit: 10 }, db).filter(
    (j) => j.type === "extract",
  );
  if (active.length) {
    throw new ApiError("import_in_progress", "An import is already queued, running, or paused for this project.", 409);
  }
  const mode = req.mode ?? (getSyncState(db, projectId)?.lastSyncedAt ? "sync" : "import");
  return createJob(
    {
      type: "extract",
      projectId,
      payload: { mode, filters: req.filters, enrich: req.enrich, estimatedCalls: req.estimatedCalls },
    },
    db,
  );
}

/** Latest extract job for a project (any status), or undefined. */
export function latestExtractJob(projectId: number, db: Db = getDb()): JobRow | undefined {
  return listJobs({ projectId, limit: 20 }, db).find((j) => j.type === "extract");
}

/** Everything the project pages need in one call: stats, latest import job, and derived pipeline state. */
export function getProjectOverview(id: number, db: Db = getDb()) {
  const project = getProject(id, db);
  const prCount = countPrs(db, id);
  const commentCount = db.select({ n: sql<number>`count(*)` }).from(comments).where(eq(comments.projectId, id)).get()?.n ?? 0;
  const job = latestExtractJob(id, db);
  const filterJob = latestFilterJob(id, db);
  const taxonomyJob = latestTaxonomyJob(id, db);
  const taxonomy = getTaxonomy(db, id);
  const classifyJob = latestClassifyJob(id, db);
  const classify = classifyCounts(db, id);
  const clusterJob = latestClusterJob(id, db);
  const generateJob = latestGenerateJob(id, db);
  const filtered = db.$client.prepare("SELECT COUNT(*) AS n FROM comment_analysis WHERE project_id = ? AND is_substantive IS NOT NULL").get(id) as { n: number };
  const summarize = (j: JobRow | undefined) => (j ? { status: j.status, error: j.error } : null);
  return {
    ...project,
    prCount,
    commentCount,
    lastSyncedAt: getSyncState(db, id)?.lastSyncedAt ?? null,
    importJob: job ? toJobView(job) : null,
    filterJob: filterJob ? toJobView(filterJob) : null,
    taxonomyJob: taxonomyJob ? toJobView(taxonomyJob) : null,
    classifyJob: classifyJob ? toJobView(classifyJob) : null,
    clusterJob: clusterJob ? toJobView(clusterJob) : null,
    generateJob: generateJob ? toJobView(generateJob) : null,
    pipeline: computePipeline({
      prCount,
      extractJob: summarize(job),
      filterJob: summarize(filterJob),
      filterStats: { total: commentCount, filtered: filtered.n },
      taxonomyJob: summarize(taxonomyJob),
      classifyJob: summarize(classifyJob),
      classifyState: classify,
      clusterJob: summarize(clusterJob),
      clusterState: clusterState(db, id),
      generateJob: summarize(generateJob),
      generateState: generateState(db, id),
      taxonomyState: { categories: taxonomy.categories.filter((c) => !c.isSystem).length, locked: taxonomy.locked },
    }),
  };
}

/** Check a GitHub token (the candidate if given, otherwise the saved one) using the free /rate_limit call. */
export async function testGithubToken(candidate?: string | null, db: Db = getDb()) {
  const token = candidate?.trim() || getSecret("github.token", db);
  if (!token) throw new ApiError("no_token", "No GitHub token to test.", 400);
  const q = await new GithubClient({ token }).fetchQuota();
  return { ok: true, limit: q.limit, remaining: q.remaining, resetAt: q.resetAt?.toISOString() ?? null };
}

/** Eligible vs up-to-date label counts for the pipeline. Zero until the taxonomy is locked. */
function classifyCounts(db: Db, projectId: number): { eligible: number; current: number } {
  try {
    const hash = getLockedTaxonomy(db, projectId).hash;
    const row = db.$client
      .prepare(
        `SELECT COUNT(*) AS eligible, COALESCE(SUM(a.category IS NOT NULL AND a.model IS ? AND a.prompt_version IS ? AND a.taxonomy_hash IS ?), 0) AS current
         FROM comments c JOIN comment_analysis a ON a.comment_id = c.id WHERE c.project_id = ? AND a.is_substantive = 1 AND TRIM(COALESCE(c.body, '')) <> ''`,
      )
      .get(bulkModelName(db), CLASSIFY_PROMPT_VERSION, hash, projectId) as { eligible: number; current: number };
    return row;
  } catch {
    return { eligible: 0, current: 0 };
  }
}
