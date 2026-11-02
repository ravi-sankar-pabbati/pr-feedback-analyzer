import { sql, type SQL } from "drizzle-orm";
import { schema, type Db } from "../db";
import { ApiError } from "../errors";
import { CATEGORY, COMMENTS_FROM, IS_BOT, commentWhere, parseFilters, type MetricFilters } from "../metrics/filters";
import { cleanSnippet, stripHtmlComments } from "../text";

// ------------------------------------------------------------------------------ filters

export interface ExplorerFilters extends MetricFilters {
  /** Full-text query over the comment body. */
  q?: string | null;
  authorType?: "human" | "bot" | null;
  severity?: "low" | "medium" | "high" | null;
  minConfidence?: number | null;
  maxConfidence?: number | null;
  unclearOnly?: boolean;
  correctedOnly?: boolean;
  /** Only members of this repeated-mistake group. */
  clusterId?: number | null;
}

const num = (v: string | null) => {
  if (v === null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function parseExplorerFilters(projectId: number, params: URLSearchParams): ExplorerFilters {
  const get = (k: string) => params.get(k)?.trim() || null;
  const authorType = get("authorType");
  const severity = get("severity");
  return {
    ...parseFilters(projectId, params),
    q: get("q"),
    authorType: authorType === "human" || authorType === "bot" ? authorType : null,
    severity: severity === "low" || severity === "medium" || severity === "high" ? severity : null,
    minConfidence: num(params.get("minConfidence")),
    maxConfidence: num(params.get("maxConfidence")),
    unclearOnly: params.get("unclearOnly") === "true",
    correctedOnly: params.get("correctedOnly") === "true",
    clusterId: num(params.get("cluster")),
  };
}

/**
 * Turns what a person typed into a safe FTS5 query: every word is quoted (so operators and punctuation can't break the
 * syntax) and matched as a prefix, all words must match. Returns null when nothing searchable is left.
 */
export function ftsQuery(input: string | null | undefined): string | null {
  const words = (input ?? "").match(/[\p{L}\p{N}_]+/gu);
  if (!words?.length) return null;
  return words.map((w) => `"${w}"*`).join(" ");
}

/** Comment filters (the shared dashboard ones, so Explorer counts match the charts) plus the Explorer-only ones. */
export function explorerWhere(f: ExplorerFilters): SQL {
  const parts: SQL[] = [commentWhere(f)];
  const fts = ftsQuery(f.q);
  if (f.q?.trim()) {
    // A query with no searchable characters (e.g. "***") matches nothing rather than everything.
    parts.push(fts ? sql`c.id IN (SELECT rowid FROM comments_fts WHERE comments_fts MATCH ${fts})` : sql`0`);
  }
  if (f.authorType === "bot") parts.push(IS_BOT);
  if (f.authorType === "human") parts.push(sql`NOT ${IS_BOT}`);
  if (f.severity) parts.push(sql`a.severity = ${f.severity}`);
  if (f.minConfidence != null) parts.push(sql`a.confidence >= ${f.minConfidence}`);
  if (f.maxConfidence != null) parts.push(sql`a.confidence <= ${f.maxConfidence}`);
  if (f.unclearOnly) parts.push(sql`${CATEGORY} = 'Unclear'`);
  if (f.correctedOnly) parts.push(sql`m.category IS NOT NULL`);
  if (f.clusterId != null) parts.push(sql`a.cluster_id = ${f.clusterId}`);
  return sql.join(parts, sql` AND `);
}

// ------------------------------------------------------------------------------ list

export const EXPLORER_SORT = {
  date: "c.created_at",
  pr: "p.number",
  author: "c.author",
  path: "c.path",
  category: "COALESCE(m.category, a.category)",
  // low < medium < high
  severity: "CASE a.severity WHEN 'low' THEN 1 WHEN 'medium' THEN 2 WHEN 'high' THEN 3 END",
  confidence: "a.confidence",
} as const;
export type ExplorerSortKey = keyof typeof EXPLORER_SORT;

export interface ExplorerRow {
  id: number;
  prNumber: number;
  prTitle: string | null;
  author: string | null;
  isBot: boolean;
  createdAt: string | null;
  path: string | null;
  type: "issue" | "review_comment" | "review";
  /** The label in effect: the manual one if there is one, else the model's. */
  category: string | null;
  modelCategory: string | null;
  corrected: boolean;
  severity: string | null;
  confidence: number | null;
  snippet: string;
  url: string;
}

/** Link to the comment on GitHub. Uses the stored URL; falls back to the PR page anchor GitHub uses for each comment type. */
export function githubCommentUrl(repoUrl: string, prNumber: number, c: { type: string; githubId: number; htmlUrl: string | null }): string {
  if (c.htmlUrl) return c.htmlUrl;
  const base = `${repoUrl.replace(/\/+$/, "")}/pull/${prNumber}`;
  if (c.type === "review_comment") return `${base}#discussion_r${c.githubId}`;
  if (c.type === "review") return `${base}#pullrequestreview-${c.githubId}`;
  return `${base}#issuecomment-${c.githubId}`;
}

export function listComments(
  db: Db,
  f: ExplorerFilters,
  opts: { sort?: ExplorerSortKey; dir?: "asc" | "desc"; page?: number; pageSize?: number } = {},
): { rows: ExplorerRow[]; total: number; page: number; pageSize: number } {
  const sort = opts.sort && opts.sort in EXPLORER_SORT ? opts.sort : "date";
  const dir = opts.dir === "asc" ? "asc" : "desc";
  const pageSize = Math.min(Math.max(Math.floor(opts.pageSize ?? 25), 1), 200);
  const page = Math.max(Math.floor(opts.page ?? 1), 1);
  const base =
    db
      .select({ u: schema.projects.repoUrl })
      .from(schema.projects)
      .where(sql`${schema.projects.id} = ${f.projectId}`)
      .get()?.u ?? "";

  const from = sql`${COMMENTS_FROM} JOIN prs p ON p.id = c.pr_id`;
  const where = explorerWhere(f);
  const total = db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM ${from} WHERE ${where}`)?.n ?? 0;
  // NULLs last in either direction; id keeps pages stable when many rows tie.
  const key = EXPLORER_SORT[sort];
  const orderBy = sql.raw(`${key} IS NULL, ${key} ${dir}, c.id ${dir}`);
  const rows = db.all<{
    id: number; github_id: number; pr_number: number; pr_title: string | null; author: string | null; bot: number; created_at: string | null;
    path: string | null; type: ExplorerRow["type"]; category: string | null; model_category: string | null; corrected: number;
    severity: string | null; confidence: number | null; body: string | null; html_url: string | null;
  }>(sql`
    SELECT c.id, c.github_id, p.number AS pr_number, p.title AS pr_title, c.author, ${IS_BOT} AS bot, c.created_at, c.path, c.type,
           ${CATEGORY} AS category, a.category AS model_category, (m.category IS NOT NULL) AS corrected,
           a.severity, a.confidence, c.body, c.html_url
    FROM ${from} WHERE ${where}
    ORDER BY ${orderBy} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);

  return {
    total,
    page,
    pageSize,
    rows: rows.map((r) => ({
      id: r.id,
      prNumber: r.pr_number,
      prTitle: r.pr_title,
      author: r.author,
      isBot: r.bot === 1,
      createdAt: r.created_at,
      path: r.path,
      type: r.type,
      category: r.category,
      modelCategory: r.model_category,
      corrected: r.corrected === 1,
      severity: r.severity,
      confidence: r.confidence,
      snippet: cleanSnippet(r.body ?? "", 180),
      url: githubCommentUrl(base, r.pr_number, { type: r.type, githubId: r.github_id, htmlUrl: r.html_url }),
    })),
  };
}

// ------------------------------------------------------------------------------ detail

export interface ThreadComment {
  id: number;
  author: string | null;
  isBot: boolean;
  createdAt: string | null;
  body: string;
}

export interface CommentDetail extends Omit<ExplorerRow, "snippet"> {
  body: string;
  diffHunk: string | null;
  line: number | null;
  summary: string | null;
  secondaryCategory: string | null;
  isActionable: boolean | null;
  model: string | null;
  promptVersion: string | null;
  /** Why the filter step dropped this comment, if it did (an excluded comment can still be opened from the Filter page). */
  noiseRule: string | null;
  /** The comment this one replies to, and the other comments in the same review thread, oldest first. */
  parent: ThreadComment | null;
  thread: ThreadComment[];
}

export function getCommentDetail(db: Db, projectId: number, commentId: number): CommentDetail {
  const r = db.get<{
    id: number; github_id: number; pr_number: number; pr_title: string | null; author: string | null; bot: number; created_at: string | null;
    path: string | null; line: number | null; type: CommentDetail["type"]; category: string | null; model_category: string | null; corrected: number;
    severity: string | null; confidence: number | null; body: string | null; diff_hunk: string | null; html_url: string | null; in_reply_to: number | null;
    pr_id: number; summary: string | null; secondary: string | null; actionable: number | null; model: string | null; prompt_version: string | null; noise_rule: string | null;
    repo_url: string;
  }>(sql`
    SELECT c.id, c.github_id, c.pr_id, p.number AS pr_number, p.title AS pr_title, c.author, ${IS_BOT} AS bot, c.created_at, c.path, c.line, c.type,
           ${CATEGORY} AS category, a.category AS model_category, (m.category IS NOT NULL) AS corrected,
           a.severity, a.confidence, c.body, c.diff_hunk, c.html_url, c.in_reply_to_id AS in_reply_to,
           a.summary, a.secondary_category AS secondary, a.is_actionable AS actionable, a.model, a.prompt_version, a.noise_rule,
           (SELECT repo_url FROM projects WHERE id = ${projectId}) AS repo_url
    FROM ${COMMENTS_FROM} JOIN prs p ON p.id = c.pr_id
    WHERE c.id = ${commentId} AND c.project_id = ${projectId}`);
  if (!r) throw new ApiError("not_found", "That comment doesn't exist in this project.", 404);

  const toThread = (x: { id: number; author: string | null; bot: number; created_at: string | null; body: string | null }): ThreadComment => ({
    id: x.id,
    author: x.author,
    isBot: x.bot === 1,
    createdAt: x.created_at,
    body: stripHtmlComments(x.body ?? ""),
  });

  // Replies only exist between inline review comments, and `in_reply_to_id` points at the parent's GitHub id.
  let parent: ThreadComment | null = null;
  let thread: ThreadComment[] = [];
  if (r.type === "review_comment") {
    const rootGithubId = r.in_reply_to ?? r.github_id;
    const members = db.all<{ id: number; author: string | null; bot: number; created_at: string | null; body: string | null; github_id: number }>(sql`
      SELECT c.id, c.github_id, c.author, ${IS_BOT} AS bot, c.created_at, c.body
      FROM ${COMMENTS_FROM}
      WHERE c.project_id = ${projectId} AND c.pr_id = ${r.pr_id} AND c.type = 'review_comment'
        AND (c.github_id = ${rootGithubId} OR c.in_reply_to_id = ${rootGithubId})
      ORDER BY c.created_at, c.id`);
    thread = members.filter((x) => x.id !== r.id).map(toThread);
    if (r.in_reply_to) {
      const p = members.find((x) => x.github_id === r.in_reply_to);
      parent = p ? toThread(p) : null;
    }
  }

  return {
    id: r.id,
    prNumber: r.pr_number,
    prTitle: r.pr_title,
    author: r.author,
    isBot: r.bot === 1,
    createdAt: r.created_at,
    path: r.path,
    line: r.line,
    type: r.type,
    category: r.category,
    modelCategory: r.model_category,
    corrected: r.corrected === 1,
    severity: r.severity,
    confidence: r.confidence,
    body: stripHtmlComments(r.body ?? ""),
    diffHunk: r.diff_hunk,
    summary: r.summary,
    secondaryCategory: r.secondary,
    isActionable: r.actionable === null ? null : r.actionable === 1,
    model: r.model,
    promptVersion: r.prompt_version,
    noiseRule: r.noise_rule,
    parent,
    thread,
    url: githubCommentUrl(r.repo_url, r.pr_number, { type: r.type, githubId: r.github_id, htmlUrl: r.html_url }),
  };
}

// ------------------------------------------------------------------------------ corrections

/** Category names a person may assign: the project's taxonomy (including Unclear). */
export function assignableCategories(db: Db, projectId: number): string[] {
  const rows = db.$client.prepare("SELECT name FROM taxonomy WHERE project_id = ? ORDER BY is_system, position, id").all(projectId) as { name: string }[];
  const names = rows.map((r) => r.name);
  if (!names.some((n) => n.toLowerCase() === "unclear")) names.push("Unclear");
  return names;
}

/**
 * Sets (or with `category = null` clears) the manual label for each comment. A manual label overrides the model's
 * everywhere, because every metric reads `COALESCE(manual_labels.category, comment_analysis.category)`.
 * Returns how many comments were changed.
 */
export function setManualLabels(db: Db, projectId: number, commentIds: number[], category: string | null): number {
  const ids = [...new Set(commentIds)];
  if (ids.length === 0) return 0;
  if (ids.length > 5000) throw new ApiError("too_many", "Too many comments in one request (limit 5000).", 400);

  let name: string | null = null;
  if (category !== null) {
    const allowed = assignableCategories(db, projectId);
    name = allowed.find((n) => n.toLowerCase() === category.trim().toLowerCase()) ?? null;
    if (!name) throw new ApiError("unknown_category", `"${category}" isn't a category in this project's taxonomy.`, 400);
  }

  const raw = db.$client;
  const owned = raw.prepare("SELECT id FROM comments WHERE project_id = ? AND id = ?");
  const put = raw.prepare(
    "INSERT INTO manual_labels (comment_id, project_id, category, labeled_at) VALUES (?, ?, ?, ?) ON CONFLICT(comment_id) DO UPDATE SET category = excluded.category, labeled_at = excluded.labeled_at",
  );
  const del = raw.prepare("DELETE FROM manual_labels WHERE comment_id = ? AND project_id = ?");
  const now = new Date().toISOString();
  let changed = 0;
  raw.transaction(() => {
    for (const id of ids) {
      if (!owned.get(projectId, id)) continue; // ignore ids from other projects
      changed += (name === null ? del.run(id, projectId) : put.run(id, projectId, name, now)).changes;
    }
  })();
  return changed;
}

export interface CorrectionStats {
  /** Comments whose label a person set. */
  corrected: number;
  /** Of those, how many differ from the model's label (the model was wrong). */
  changedFromModel: number;
  /** Corrections where the person agreed with the model, i.e. a confirmed label. */
  agreed: number;
}

/** Counts used by the validation view (spec 13): how often the model's label survives human review. */
export function correctionStats(db: Db, projectId: number): CorrectionStats {
  const r = db.get<{ n: number; changed: number | null }>(sql`
    SELECT COUNT(*) AS n, SUM(CASE WHEN COALESCE(a.category, '') <> m.category THEN 1 ELSE 0 END) AS changed
    FROM manual_labels m LEFT JOIN comment_analysis a ON a.comment_id = m.comment_id
    WHERE m.project_id = ${projectId} AND m.category IS NOT NULL`);
  const n = r?.n ?? 0;
  const changed = r?.changed ?? 0;
  return { corrected: n, changedFromModel: changed, agreed: n - changed };
}
