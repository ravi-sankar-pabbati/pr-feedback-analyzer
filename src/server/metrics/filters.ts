import { sql, type SQL } from "drizzle-orm";

export interface MetricFilters {
  projectId: number;
  /** Inclusive ISO bounds, normalized to `YYYY-MM-DDTHH:MM:SSZ` so they compare correctly with GitHub timestamps. */
  from?: string | null;
  to?: string | null;
  /** Comment author for feedback metrics; PR author for velocity metrics. */
  author?: string | null;
  /** Path prefix, applied to comments only (velocity is PR-level). */
  path?: string | null;
  category?: string | null;
  /** Velocity excludes bot-authored PRs (Dependabot etc.) unless false. */
  excludeBotPrs: boolean;
}

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** Accepts `YYYY-MM-DD` or a full ISO timestamp. A date-only `to` means the end of that day. */
export function normalizeBound(value: string | null | undefined, end: boolean): string | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}${end ? "T23:59:59Z" : "T00:00:00Z"}`;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : iso(d);
}

export function parseFilters(projectId: number, params: URLSearchParams): MetricFilters {
  const get = (k: string) => params.get(k)?.trim() || null;
  return {
    projectId,
    from: normalizeBound(get("from"), false),
    to: normalizeBound(get("to"), true),
    author: get("author"),
    path: get("path"),
    category: get("category"),
    excludeBotPrs: params.get("includeBotPrs") !== "true",
  };
}

// ---- shared SQL fragments ---------------------------------------------------------

/** Comments joined with their (optional) analysis and manual label. A manual label overrides the LLM's. */
export const COMMENTS_FROM = sql`comments c
  LEFT JOIN comment_analysis a ON a.comment_id = c.id
  LEFT JOIN manual_labels m ON m.comment_id = c.id`;

/**
 * Bot/AI author. Once the filter step has run, its decision is authoritative (it honours the allow-list and login
 * patterns); before that we fall back to GitHub's account type.
 */
export const IS_BOT = sql`(COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) = 1)`;
export const CATEGORY = sql`COALESCE(m.category, a.category)`;

const and = (parts: SQL[]) => sql.join(parts, sql` AND `);
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** WHERE clause for comment-level metrics. Non-substantive comments and empty review wrappers are excluded. */
export function commentWhere(f: MetricFilters, opts: { ignoreCategory?: boolean } = {}): SQL {
  const parts: SQL[] = [
    sql`c.project_id = ${f.projectId}`,
    sql`COALESCE(a.is_substantive, 1) = 1`,
    sql`NOT (c.type = 'review' AND COALESCE(c.body, '') = '')`,
  ];
  if (f.from) parts.push(sql`c.created_at >= ${f.from}`);
  if (f.to) parts.push(sql`c.created_at <= ${f.to}`);
  if (f.author) parts.push(sql`c.author = ${f.author}`);
  if (f.path) parts.push(sql`c.path LIKE ${escapeLike(f.path) + "%"} ESCAPE '\\'`);
  if (f.category && !opts.ignoreCategory) parts.push(sql`${CATEGORY} = ${f.category}`);
  return and(parts);
}

/** WHERE clause for PR-level (velocity) metrics. */
export function prWhere(f: MetricFilters): SQL {
  const parts: SQL[] = [sql`p.project_id = ${f.projectId}`];
  if (f.from) parts.push(sql`p.created_at >= ${f.from}`);
  if (f.to) parts.push(sql`p.created_at <= ${f.to}`);
  if (f.author) parts.push(sql`p.author = ${f.author}`);
  if (f.excludeBotPrs) parts.push(sql`COALESCE(p.author_type, 'User') <> 'Bot'`);
  return and(parts);
}
