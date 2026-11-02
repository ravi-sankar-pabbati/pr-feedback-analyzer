import type { Db } from "../db";

export interface SampledComment {
  id: number;
  prNumber: number;
  author: string | null;
  isBot: boolean;
  type: "issue" | "review_comment" | "review";
  path: string | null;
  line: number | null;
  body: string;
  diffHunk: string | null;
  /** Text of the comment this one replies to, for context. */
  parentBody: string | null;
}

/** Small deterministic PRNG so the same project always yields the same sample (reproducible taxonomy runs). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], rnd: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Take up to `n` items, spreading them across PRs (round-robin) so one busy PR can't dominate. */
export function spreadAcrossPrs<T extends { prId: number }>(items: T[], n: number, rnd: () => number): T[] {
  const byPr = new Map<number, T[]>();
  for (const it of shuffle(items, rnd)) byPr.set(it.prId, [...(byPr.get(it.prId) ?? []), it]);
  const queues = shuffle([...byPr.values()], rnd);
  const out: T[] = [];
  for (let round = 0; out.length < n && queues.some((q) => q.length > round); round++) {
    for (const q of queues) {
      if (out.length >= n) break;
      if (q.length > round) out.push(q[round]);
    }
  }
  return out;
}

interface Candidate {
  id: number;
  prId: number;
  isBot: boolean;
}

export interface SampleOptions {
  size?: number;
  /** Target share of people's comments, so the taxonomy reflects human feedback and not only bot output. */
  humanShare?: number;
  seed?: number;
}

/** Total comments eligible for sampling (substantive, non-empty). */
export function countEligible(db: Db, projectId: number): number {
  return (db.$client.prepare(ELIGIBLE_COUNT_SQL).get(projectId) as { n: number }).n;
}

const ELIGIBLE = `
  FROM comments c LEFT JOIN comment_analysis a ON a.comment_id = c.id
  WHERE c.project_id = ? AND COALESCE(a.is_substantive, 1) = 1 AND TRIM(COALESCE(c.body, '')) <> ''`;
const ELIGIBLE_COUNT_SQL = `SELECT COUNT(*) AS n ${ELIGIBLE}`;

/**
 * Stratified, deterministic sample of substantive comments: roughly half from people and half from bots when both exist,
 * spread across as many PRs as possible. Each comment is returned with the diff hunk and its parent comment for context.
 */
export function sampleComments(db: Db, projectId: number, opts: SampleOptions = {}): SampledComment[] {
  const size = opts.size ?? 300;
  const rnd = mulberry32(opts.seed ?? projectId * 7919);
  const client = db.$client;

  const rows = client
    .prepare(
      `SELECT c.id AS id, c.pr_id AS prId,
              COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) AS bot ${ELIGIBLE}`,
    )
    .all(projectId) as { id: number; prId: number; bot: number }[];
  const candidates: Candidate[] = rows.map((r) => ({ id: r.id, prId: r.prId, isBot: r.bot === 1 }));
  if (candidates.length <= size) return load(db, projectId, shuffle(candidates, rnd).map((c) => c.id));

  const humans = candidates.filter((c) => !c.isBot);
  const bots = candidates.filter((c) => c.isBot);
  let humanTarget = Math.min(humans.length, Math.round(size * (opts.humanShare ?? 0.5)));
  const botTarget = Math.min(bots.length, size - humanTarget);
  humanTarget = Math.min(humans.length, size - botTarget); // hand unused bot quota back to people

  const picked = [...spreadAcrossPrs(humans, humanTarget, rnd), ...spreadAcrossPrs(bots, botTarget, rnd)];
  return load(db, projectId, shuffle(picked, rnd).map((c) => c.id));
}

function load(db: Db, projectId: number, ids: number[]): SampledComment[] {
  if (!ids.length) return [];
  const client = db.$client;
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    rows.push(
      ...(client
        .prepare(
          `SELECT c.id, p.number AS prNumber, c.author, c.type, c.path, c.line, c.body, c.diff_hunk AS diffHunk,
                  COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) AS bot,
                  (SELECT pc.body FROM comments pc WHERE pc.project_id = c.project_id AND pc.type = 'review_comment'
                     AND pc.github_id = c.in_reply_to_id) AS parentBody
           FROM comments c JOIN prs p ON p.id = c.pr_id LEFT JOIN comment_analysis a ON a.comment_id = c.id
           WHERE c.project_id = ? AND c.id IN (${chunk.map(() => "?").join(",")})`,
        )
        .all(projectId, ...chunk) as Record<string, unknown>[]),
    );
  }
  const byId = new Map(rows.map((r) => [r.id as number, r]));
  return ids
    .map((id) => byId.get(id))
    .filter((r): r is Record<string, unknown> => !!r)
    .map((r) => ({
      id: r.id as number,
      prNumber: r.prNumber as number,
      author: (r.author as string | null) ?? null,
      isBot: r.bot === 1,
      type: r.type as SampledComment["type"],
      path: (r.path as string | null) ?? null,
      line: (r.line as number | null) ?? null,
      body: (r.body as string | null) ?? "",
      diffHunk: (r.diffHunk as string | null) ?? null,
      parentBody: (r.parentBody as string | null) ?? null,
    }));
}

/** Load specific comments (used when re-examining one category, e.g. to split it). */
export function loadComments(db: Db, projectId: number, ids: number[]): SampledComment[] {
  return load(db, projectId, ids);
}
