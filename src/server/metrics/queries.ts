import { eq, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "../db";
import { topRepeatedMistakes } from "../cluster/queries";
import { CATEGORY, COMMENTS_FROM, IS_BOT, commentWhere, prWhere, type MetricFilters } from "./filters";
import {
  SIZE_BUCKETS,
  approximate,
  durationHistogram,
  durationStats,
  exact,
  hoursBetween,
  median,
  sizeBucket,
  unavailable,
  type DurationStats,
  type HistogramBucket,
  type Metric,
} from "./stats";

const ENRICH_HINT =
  "Needs enrichment. Tick 'Enrich with reviews and PR size' on the Import page, or add a GitHub token for the higher rate limit.";

export function isEnriched(db: Db, projectId: number): boolean {
  return db.select({ e: schema.projects.isEnriched }).from(schema.projects).where(eq(schema.projects.id, projectId)).get()?.e === 1;
}

// ---------------------------------------------------------------- feedback (comment) metrics

export interface CommentCounts {
  total: number;
  human: number;
  bot: number;
  /** Share of comments authored by AI/bots, 0-100 (null when there are no comments). */
  aiSharePct: number | null;
  prsWithComments: number;
}

export function commentCounts(db: Db, f: MetricFilters): CommentCounts {
  const row = db.get<{ total: number; bot: number | null; prs: number }>(sql`
    SELECT COUNT(*) AS total, SUM(CASE WHEN ${IS_BOT} THEN 1 ELSE 0 END) AS bot, COUNT(DISTINCT c.pr_id) AS prs
    FROM ${COMMENTS_FROM} WHERE ${commentWhere(f)}`);
  const total = row?.total ?? 0;
  const bot = row?.bot ?? 0;
  return { total, human: total - bot, bot, aiSharePct: total ? (bot / total) * 100 : null, prsWithComments: row?.prs ?? 0 };
}

export interface TrendPoint {
  period: string;
  human: number;
  bot: number;
}

/** Comments over time, split human vs bot. Daily for short ranges, weekly (Monday-start) beyond ~2 months. */
export function commentTrend(db: Db, f: MetricFilters): { granularity: "day" | "week"; points: TrendPoint[] } {
  const rows = db.all<{ day: string; bot: number; total: number }>(sql`
    SELECT substr(c.created_at, 1, 10) AS day,
           SUM(CASE WHEN ${IS_BOT} THEN 1 ELSE 0 END) AS bot, COUNT(*) AS total
    FROM ${COMMENTS_FROM} WHERE ${commentWhere(f)} AND c.created_at IS NOT NULL
    GROUP BY day ORDER BY day`);
  const granularity = rows.length > 60 ? "week" : "day";
  const buckets = new Map<string, TrendPoint>();
  for (const r of rows) {
    let period = r.day;
    if (granularity === "week") {
      const d = new Date(`${r.day}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // back to Monday
      period = d.toISOString().slice(0, 10);
    }
    const p = buckets.get(period) ?? { period, human: 0, bot: 0 };
    p.bot += r.bot;
    p.human += r.total - r.bot;
    buckets.set(period, p);
  }
  return { granularity, points: [...buckets.values()].sort((a, b) => a.period.localeCompare(b.period)) };
}

export interface CategoryRow {
  category: string;
  human: number;
  bot: number;
  total: number;
  aiSharePct: number;
}

/**
 * Comments per category, split human vs bot. Empty until comments are classified (spec 08).
 * Intentionally ignores the category filter so the whole breakdown stays visible while one is selected.
 */
export function categoryBreakdown(db: Db, f: MetricFilters): { classified: number; rows: CategoryRow[] } {
  // Alias is `cat` (not `category`) because the joined tables also have a `category` column, which makes GROUP BY ambiguous.
  const rows = db.all<{ cat: string; bot: number; total: number }>(sql`
    SELECT ${CATEGORY} AS cat, SUM(CASE WHEN ${IS_BOT} THEN 1 ELSE 0 END) AS bot, COUNT(*) AS total
    FROM ${COMMENTS_FROM}
    WHERE ${commentWhere(f, { ignoreCategory: true })} AND ${CATEGORY} IS NOT NULL
    GROUP BY cat ORDER BY total DESC, cat`);
  return {
    classified: rows.reduce((s, r) => s + r.total, 0),
    rows: rows.map((r) => ({ category: r.cat, human: r.total - r.bot, bot: r.bot, total: r.total, aiSharePct: (r.bot / r.total) * 100 })),
  };
}

/** AI/bot share overall and per category (PRD B7). */
export function aiShare(db: Db, f: MetricFilters) {
  const overall = commentCounts(db, f);
  return { overall: { bot: overall.bot, total: overall.total, pct: overall.aiSharePct }, byCategory: categoryBreakdown(db, f).rows };
}

/** Which bots/AI reviewers comment the most. Humans are never listed individually (team-level reporting). */
export function botAuthors(db: Db, f: MetricFilters, limit = 10): { author: string; count: number }[] {
  return db.all<{ author: string; count: number }>(sql`
    SELECT COALESCE(c.author, '(unknown)') AS author, COUNT(*) AS count
    FROM ${COMMENTS_FROM} WHERE ${commentWhere(f)} AND ${IS_BOT}
    GROUP BY author ORDER BY count DESC, author LIMIT ${limit}`);
}

export interface AreaRow {
  area: string;
  human: number;
  bot: number;
  total: number;
}

/** Inline-comment volume by code area (first two path segments). */
export function areaBreakdown(db: Db, f: MetricFilters, limit = 10): AreaRow[] {
  const rows = db.all<{ path: string; bot: number; total: number }>(sql`
    SELECT c.path AS path, SUM(CASE WHEN ${IS_BOT} THEN 1 ELSE 0 END) AS bot, COUNT(*) AS total
    FROM ${COMMENTS_FROM} WHERE ${commentWhere(f)} AND c.path IS NOT NULL AND c.path <> '' GROUP BY c.path`);
  const areas = new Map<string, AreaRow>();
  for (const r of rows) {
    const segs = r.path.split("/");
    const area = segs.length > 2 ? `${segs[0]}/${segs[1]}/` : segs.length === 2 ? `${segs[0]}/` : "(repo root)";
    const a = areas.get(area) ?? { area, human: 0, bot: 0, total: 0 };
    a.bot += r.bot;
    a.human += r.total - r.bot;
    a.total += r.total;
    areas.set(area, a);
  }
  return [...areas.values()].sort((a, b) => b.total - a.total || a.area.localeCompare(b.area)).slice(0, limit);
}

// ---------------------------------------------------------------------- velocity (PR) metrics

interface PrRow {
  id: number;
  number: number;
  title: string | null;
  author: string | null;
  state: string | null;
  created_at: string | null;
  merged_at: string | null;
  closed_at: string | null;
  first_review_at: string | null;
  additions: number | null;
  deletions: number | null;
  changed_files: number | null;
}

function loadPrs(db: Db, f: MetricFilters): PrRow[] {
  return db.all<PrRow>(sql`
    SELECT p.id, p.number, p.title, p.author, p.state, p.created_at, p.merged_at, p.closed_at,
           p.first_review_at, p.additions, p.deletions, p.changed_files
    FROM prs p WHERE ${prWhere(f)}`);
}

export interface SizeSegment {
  key: string;
  label: string;
  prs: number;
  medianCloseHours: number | null;
  medianFirstReviewHours: number | null;
}

export interface ReviewRounds {
  /** Number of PRs with 0, 1, 2, 3, 4+ review submissions by a non-author human. */
  distribution: HistogramBucket[];
  meanRounds: number;
  prs: number;
}

export interface Velocity {
  prs: { total: number; open: number; merged: number; closedUnmerged: number };
  timeToCloseMerged: Metric<DurationStats>;
  timeToCloseUnmerged: Metric<DurationStats>;
  timeToFirstReview: Metric<DurationStats>;
  reviewRounds: Metric<ReviewRounds>;
  sizeSegments: Metric<SizeSegment[]>;
  closeHistogram: HistogramBucket[];
  firstReviewHistogram: HistogramBucket[];
}

export function velocity(db: Db, f: MetricFilters): Velocity {
  const enriched = isEnriched(db, f.projectId);
  const prs = loadPrs(db, f);

  const mergedHours: number[] = [];
  const unmergedHours: number[] = [];
  const firstReviewHours: number[] = [];
  let open = 0;
  for (const p of prs) {
    if (p.state === "open") open++;
    if (p.merged_at) {
      const h = hoursBetween(p.created_at, p.merged_at);
      if (h !== null) mergedHours.push(h);
    } else if (p.closed_at && p.state !== "open") {
      const h = hoursBetween(p.created_at, p.closed_at);
      if (h !== null) unmergedHours.push(h);
    }
    const fr = hoursBetween(p.created_at, p.first_review_at);
    if (fr !== null) firstReviewHours.push(fr);
  }

  const none = (what: string) => unavailable<DurationStats>(`No ${what} in the selected range.`);
  const mergedStats = durationStats(mergedHours);
  const unmergedStats = durationStats(unmergedHours);
  const frStats = durationStats(firstReviewHours);

  const timeToFirstReview: Metric<DurationStats> = !frStats
    ? none("PRs with a human review comment")
    : enriched
      ? exact(frStats)
      : approximate(
          frStats,
          "Approximated from the earliest comment by a human other than the PR author. Exact review timing needs enrichment (reviews).",
        );

  // ---- review rounds and size need per-PR data fetched during enrichment
  let reviewRounds: Metric<ReviewRounds>;
  let sizeSegments: Metric<SizeSegment[]>;
  if (!enriched) {
    reviewRounds = unavailable(ENRICH_HINT);
    sizeSegments = unavailable(ENRICH_HINT);
  } else {
    const roundRows = db.all<{ pr_id: number; n: number }>(sql`
      SELECT c.pr_id AS pr_id, COUNT(*) AS n
      FROM comments c JOIN prs p ON p.id = c.pr_id
      WHERE c.project_id = ${f.projectId} AND c.type = 'review'
        AND COALESCE(c.author_type, 'User') <> 'Bot' AND c.author <> COALESCE(p.author, '')
        AND c.review_state IN ('APPROVED', 'CHANGES_REQUESTED', 'COMMENTED')
      GROUP BY c.pr_id`);
    const perPr = new Map(roundRows.map((r) => [r.pr_id, r.n]));
    const labels = ["0", "1", "2", "3", "4+"];
    const dist = labels.map((label) => ({ label, count: 0 }));
    let sum = 0;
    for (const p of prs) {
      const n = perPr.get(p.id) ?? 0;
      dist[Math.min(n, 4)].count++;
      sum += n;
    }
    reviewRounds = prs.length ? exact({ distribution: dist, meanRounds: sum / prs.length, prs: prs.length }) : unavailable("No PRs in the selected range.");

    const sized = prs.filter((p) => p.additions !== null && p.deletions !== null);
    if (!sized.length) {
      sizeSegments = unavailable("PR sizes haven't been fetched for the PRs in this range yet.");
    } else {
      const groups = new Map<string, PrRow[]>();
      for (const p of sized) {
        const b = sizeBucket((p.additions ?? 0) + (p.deletions ?? 0));
        groups.set(b.key, [...(groups.get(b.key) ?? []), p]);
      }
      sizeSegments = exact(
        SIZE_BUCKETS.map((b) => {
          const g = groups.get(b.key) ?? [];
          const close = g.map((p) => hoursBetween(p.created_at, p.merged_at)).filter((h): h is number => h !== null);
          const review = g.map((p) => hoursBetween(p.created_at, p.first_review_at)).filter((h): h is number => h !== null);
          return { key: b.key, label: b.label, prs: g.length, medianCloseHours: median(close), medianFirstReviewHours: median(review) };
        }),
      );
    }
  }

  return {
    prs: {
      total: prs.length,
      open,
      merged: prs.filter((p) => p.merged_at).length,
      closedUnmerged: unmergedHours.length,
    },
    timeToCloseMerged: mergedStats ? exact(mergedStats) : none("merged PRs"),
    timeToCloseUnmerged: unmergedStats ? exact(unmergedStats) : none("PRs closed without merging"),
    timeToFirstReview,
    reviewRounds,
    sizeSegments,
    closeHistogram: durationHistogram(mergedHours),
    firstReviewHistogram: durationHistogram(firstReviewHours),
  };
}

// ------------------------------------------------------------------------------- PR table

export const PR_SORT_COLUMNS = {
  number: "p.number",
  title: "p.title",
  author: "p.author",
  state: "p.state",
  created: "p.created_at",
  timeToClose: "time_to_close_h",
  timeToFirstReview: "time_to_first_review_h",
  size: "size_lines",
  comments: "comment_count",
} as const;
export type PrSortKey = keyof typeof PR_SORT_COLUMNS;

export interface PrTableRow {
  id: number;
  number: number;
  title: string | null;
  author: string | null;
  state: string | null;
  createdAt: string | null;
  timeToCloseHours: number | null;
  timeToFirstReviewHours: number | null;
  sizeLines: number | null;
  changedFiles: number | null;
  commentCount: number;
  url: string;
}

export function prTable(
  db: Db,
  f: MetricFilters,
  opts: { sort?: PrSortKey; dir?: "asc" | "desc"; page?: number; pageSize?: number } = {},
  repoUrl?: string,
): { rows: PrTableRow[]; total: number; page: number; pageSize: number } {
  const sort = opts.sort && opts.sort in PR_SORT_COLUMNS ? opts.sort : "created";
  const dir = opts.dir === "asc" ? "asc" : "desc";
  const pageSize = Math.min(Math.max(opts.pageSize ?? 25, 1), 200);
  const page = Math.max(opts.page ?? 1, 1);
  const base =
    repoUrl ??
    (() => {
      const p = db.select({ u: schema.projects.repoUrl }).from(schema.projects).where(eq(schema.projects.id, f.projectId)).get();
      return p?.u ?? "";
    })();

  const total = db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM prs p WHERE ${prWhere(f)}`)?.n ?? 0;
  // NULLs sort last in either direction so unknown values never crowd out real ones.
  const orderBy = sql.raw(`${PR_SORT_COLUMNS[sort]} IS NULL, ${PR_SORT_COLUMNS[sort]} ${dir}, p.number DESC`);
  const rows = db.all<{
    id: number; number: number; title: string | null; author: string | null; state: string | null; created_at: string | null;
    time_to_close_h: number | null; time_to_first_review_h: number | null; size_lines: number | null; changed_files: number | null; comment_count: number;
  }>(sql`
    SELECT p.id, p.number, p.title, p.author, p.state, p.created_at, p.changed_files,
      CASE WHEN COALESCE(p.merged_at, p.closed_at) IS NOT NULL AND p.state <> 'open'
        THEN (julianday(COALESCE(p.merged_at, p.closed_at)) - julianday(p.created_at)) * 24 END AS time_to_close_h,
      CASE WHEN p.first_review_at IS NOT NULL
        THEN (julianday(p.first_review_at) - julianday(p.created_at)) * 24 END AS time_to_first_review_h,
      CASE WHEN p.additions IS NOT NULL THEN p.additions + COALESCE(p.deletions, 0) END AS size_lines,
      (SELECT COUNT(*) FROM comments c WHERE c.pr_id = p.id AND NOT (c.type = 'review' AND COALESCE(c.body, '') = '')) AS comment_count
    FROM prs p WHERE ${prWhere(f)}
    ORDER BY ${orderBy} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);

  return {
    total,
    page,
    pageSize,
    rows: rows.map((r) => ({
      id: r.id,
      number: r.number,
      title: r.title,
      author: r.author,
      state: r.state,
      createdAt: r.created_at,
      timeToCloseHours: r.time_to_close_h !== null && r.time_to_close_h >= 0 ? r.time_to_close_h : null,
      timeToFirstReviewHours: r.time_to_first_review_h !== null && r.time_to_first_review_h >= 0 ? r.time_to_first_review_h : null,
      sizeLines: r.size_lines,
      changedFiles: r.changed_files,
      commentCount: r.comment_count,
      url: `${base}/pull/${r.number}`,
    })),
  };
}

// ----------------------------------------------------------------------- filters + bundles

export interface FilterOptions {
  /** Comment authors (Dashboard filter). */
  authors: { login: string; isBot: boolean; count: number }[];
  /** PR authors (Velocity filter). */
  prAuthors: { login: string; isBot: boolean; count: number }[];
  categories: string[];
  areas: string[];
}

export function filterOptions(db: Db, projectId: number): FilterOptions {
  const authors = db.all<{ login: string; bot: number; count: number }>(sql`
    SELECT c.author AS login, MAX(c.author_type = 'Bot') AS bot, COUNT(*) AS count
    FROM comments c WHERE c.project_id = ${projectId} AND c.author IS NOT NULL
    GROUP BY c.author ORDER BY count DESC LIMIT 200`);
  const categories = db.all<{ cat: string }>(sql`
    SELECT DISTINCT ${CATEGORY} AS cat FROM ${COMMENTS_FROM}
    WHERE c.project_id = ${projectId} AND ${CATEGORY} IS NOT NULL ORDER BY cat`);
  const areas = db.all<{ path: string }>(sql`
    SELECT DISTINCT c.path AS path FROM comments c WHERE c.project_id = ${projectId} AND c.path IS NOT NULL AND c.path <> ''`);
  const dirs = new Map<string, number>();
  for (const { path } of areas) {
    const segs = path.split("/");
    if (segs.length > 2) dirs.set(`${segs[0]}/${segs[1]}/`, 1);
    if (segs.length > 1) dirs.set(`${segs[0]}/`, 1);
  }
  const prAuthors = db.all<{ login: string; bot: number; count: number }>(sql`
    SELECT p.author AS login, MAX(p.author_type = 'Bot') AS bot, COUNT(*) AS count
    FROM prs p WHERE p.project_id = ${projectId} AND p.author IS NOT NULL
    GROUP BY p.author ORDER BY count DESC LIMIT 200`);
  return {
    authors: authors.map((a) => ({ login: a.login, isBot: a.bot === 1, count: a.count })),
    prAuthors: prAuthors.map((a) => ({ login: a.login, isBot: a.bot === 1, count: a.count })),
    categories: categories.map((c) => c.cat),
    areas: [...dirs.keys()].sort(),
  };
}

/** Everything the Dashboard needs in one call. */
export function dashboard(f: MetricFilters, db: Db = getDb()) {
  return {
    counts: commentCounts(db, f),
    trend: commentTrend(db, f),
    categories: categoryBreakdown(db, f),
    botAuthors: botAuthors(db, f),
    areas: areaBreakdown(db, f),
    // The author filter here means "comment author"; velocity is about PR authors, so it is not applied.
    velocity: velocity(db, { ...f, author: null }),
    repeatedMistakes: topRepeatedMistakes(db, f.projectId),
  };
}
