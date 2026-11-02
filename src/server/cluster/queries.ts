import type { Db } from "../db";
import { ApiError } from "../errors";
import { githubCommentUrl } from "../explorer/service";
import { cleanSnippet } from "../text";

/** Counts are computed from the members' current rows, so they always agree with what the Explorer lists for the cluster. */
const MEMBERS = `comment_analysis a JOIN comments c ON c.id = a.comment_id JOIN prs p ON p.id = c.pr_id`;

export interface ClusterSummary {
  id: number;
  category: string;
  title: string;
  description: string | null;
  comments: number;
  prs: number;
  humanComments: number;
  aiComments: number;
  representative: { id: number; snippet: string; url: string } | null;
  /** Most common directories the comments landed on. */
  topAreas: { area: string; count: number }[];
}

export const dirOf = (path: string | null, depth: number): string => {
  if (!path) return "(conversation)";
  const segs = path.split("/");
  return segs.length <= 1 ? "(root)" : `${segs.slice(0, Math.min(depth, segs.length - 1)).join("/")}/`;
};

interface Row {
  id: number;
  category: string;
  title: string;
  description: string | null;
  rep: number | null;
  comments: number;
  prs: number;
  bots: number;
}

function repoUrl(db: Db, projectId: number): string {
  return (db.$client.prepare("SELECT repo_url AS u FROM projects WHERE id = ?").get(projectId) as { u: string } | undefined)?.u ?? "";
}

function summarize(db: Db, projectId: number, rows: Row[], depth: number): ClusterSummary[] {
  const base = repoUrl(db, projectId);
  const rep = db.$client.prepare("SELECT c.id, c.github_id AS gid, c.type, c.body, c.html_url AS url, p.number AS pr FROM comments c JOIN prs p ON p.id = c.pr_id WHERE c.id = ?");
  const paths = db.$client.prepare(`SELECT c.path FROM ${MEMBERS} WHERE a.cluster_id = ?`);
  return rows.map((r) => {
    const rp = r.rep ? (rep.get(r.rep) as { id: number; gid: number; type: string; body: string | null; url: string | null; pr: number } | undefined) : undefined;
    const areas = new Map<string, number>();
    for (const { path } of paths.all(r.id) as { path: string | null }[]) {
      const d = dirOf(path, depth);
      areas.set(d, (areas.get(d) ?? 0) + 1);
    }
    return {
      id: r.id,
      category: r.category,
      title: r.title,
      description: r.description,
      comments: r.comments,
      prs: r.prs,
      humanComments: r.comments - r.bots,
      aiComments: r.bots,
      representative: rp ? { id: rp.id, snippet: cleanSnippet(rp.body ?? "", 220), url: githubCommentUrl(base, rp.pr, { type: rp.type, githubId: rp.gid, htmlUrl: rp.url }) } : null,
      topAreas: [...areas].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([area, count]) => ({ area, count })),
    };
  });
}

const BASE_SELECT = `
  SELECT k.id, k.category, k.title, k.description, k.representative_comment_id AS rep,
         COUNT(a.comment_id) AS comments, COUNT(DISTINCT c.pr_id) AS prs,
         COALESCE(SUM(COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) = 1), 0) AS bots
  FROM clusters k JOIN comment_analysis a ON a.cluster_id = k.id JOIN comments c ON c.id = a.comment_id JOIN prs p ON p.id = c.pr_id
  WHERE k.project_id = ?`;

export const CLUSTER_SORTS = { comments: "comments DESC, prs DESC", prs: "prs DESC, comments DESC" } as const;

/** Repeated mistakes, biggest first. */
export function listClusters(db: Db, projectId: number, opts: { category?: string | null; sort?: keyof typeof CLUSTER_SORTS; limit?: number; depth?: number } = {}): ClusterSummary[] {
  const order = CLUSTER_SORTS[opts.sort ?? "comments"] ?? CLUSTER_SORTS.comments;
  const args: (string | number)[] = [projectId];
  let where = "";
  if (opts.category) {
    where = " AND k.category = ?";
    args.push(opts.category);
  }
  const limit = opts.limit ? ` LIMIT ${Math.max(1, Math.floor(opts.limit))}` : "";
  const rows = db.$client.prepare(`${BASE_SELECT}${where} GROUP BY k.id ORDER BY ${order}, k.id${limit}`).all(...args) as Row[];
  return summarize(db, projectId, rows, opts.depth ?? 2);
}

export interface ClusterDetail extends ClusterSummary {
  examples: { id: number; prNumber: number; author: string | null; isBot: boolean; path: string | null; createdAt: string | null; snippet: string; url: string }[];
  byArea: { area: string; count: number }[];
  /** Only present when the caller opted in to per-person reporting. */
  byAuthor: { author: string; isBot: boolean; count: number }[] | null;
  prList: { number: number; title: string | null; count: number; url: string }[];
}

export function getCluster(db: Db, projectId: number, id: number, opts: { depth?: number; includeAuthors?: boolean } = {}): ClusterDetail {
  const depth = Math.min(Math.max(Math.floor(opts.depth ?? 2), 1), 6);
  const row = db.$client.prepare(`${BASE_SELECT} AND k.id = ? GROUP BY k.id`).get(projectId, id) as Row | undefined;
  if (!row) throw new ApiError("not_found", "That group doesn't exist (it may have been replaced by a newer run).", 404);
  const [summary] = summarize(db, projectId, [row], depth);
  const base = repoUrl(db, projectId);

  const members = db.$client
    .prepare(
      `SELECT c.id, c.github_id AS gid, c.type, c.author, COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) AS bot,
              c.path, c.created_at AS createdAt, c.body, c.html_url AS url, p.number AS pr, p.title AS prTitle
       FROM ${MEMBERS} WHERE a.cluster_id = ? ORDER BY c.created_at DESC, c.id DESC`,
    )
    .all(id) as { id: number; gid: number; type: string; author: string | null; bot: number; path: string | null; createdAt: string | null; body: string | null; url: string | null; pr: number; prTitle: string | null }[];

  const area = new Map<string, number>();
  const author = new Map<string, { isBot: boolean; count: number }>();
  const prs = new Map<number, { title: string | null; count: number }>();
  for (const m of members) {
    area.set(dirOf(m.path, depth), (area.get(dirOf(m.path, depth)) ?? 0) + 1);
    const key = m.author ?? "unknown";
    author.set(key, { isBot: m.bot === 1, count: (author.get(key)?.count ?? 0) + 1 });
    prs.set(m.pr, { title: m.prTitle, count: (prs.get(m.pr)?.count ?? 0) + 1 });
  }
  const desc = <T extends { count: number }>(a: T, b: T) => b.count - a.count;
  return {
    ...summary,
    examples: members.slice(0, 15).map((m) => ({
      id: m.id,
      prNumber: m.pr,
      author: opts.includeAuthors ? m.author : null,
      isBot: m.bot === 1,
      path: m.path,
      createdAt: m.createdAt,
      snippet: cleanSnippet(m.body ?? "", 260),
      url: githubCommentUrl(base, m.pr, { type: m.type, githubId: m.gid, htmlUrl: m.url }),
    })),
    byArea: [...area].map(([a, count]) => ({ area: a, count })).sort((a, b) => desc(a, b) || a.area.localeCompare(b.area)),
    byAuthor: opts.includeAuthors ? [...author].map(([a, v]) => ({ author: a, ...v })).sort(desc) : null,
    prList: [...prs].map(([number, v]) => ({ number, title: v.title, count: v.count, url: `${base.replace(/\/+$/, "")}/pull/${number}` })).sort((a, b) => desc(a, b) || b.number - a.number),
  };
}

/** Dashboard widget: the biggest repeated mistakes. */
export function topRepeatedMistakes(db: Db, projectId: number, limit = 5): { id: number; title: string; category: string; comments: number; prs: number }[] {
  return listClusters(db, projectId, { limit }).map((c) => ({ id: c.id, title: c.title, category: c.category, comments: c.comments, prs: c.prs }));
}
