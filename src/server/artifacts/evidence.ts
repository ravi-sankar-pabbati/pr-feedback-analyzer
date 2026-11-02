import type { Db } from "../db";
import { redactForLlm } from "../llm/redact";
import { plainReviewText, stripHtmlComments } from "../text";

/** One real review comment offered to the model (and shown in the skill) as grounding. Never carries an author name. */
export interface EvidenceItem {
  id: number;
  prNumber: number;
  path: string | null;
  summary: string;
  /** The comment text, anonymized. */
  comment: string;
  /** The last few lines of the diff hunk the comment was left on, anonymized. */
  hunk: string | null;
  isBot: boolean;
  severity: "low" | "medium" | "high" | null;
  clusterId: number | null;
}

export const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "category";

/** Removes what could identify a person or leak a secret: secrets and emails (shared redactor), @handles and profile links. */
export function anonymize(text: string): string {
  return redactForLlm(stripHtmlComments(text))
    .replace(/https?:\/\/github\.com\/(?!(?:[\w.-]+\/[\w.-]+\/(?:pull|issues|blob|commit|security)))[\w.-]+\/?(?=\s|\)|$)/g, "[profile link]")
    .replace(/(^|[^\w`/])@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?/g, "$1@user");
}

const SEVERITY_RANK = { high: 3, medium: 2, low: 1 } as const;

export interface EvidenceRow {
  id: number;
  prId: number;
  prNumber: number;
  path: string | null;
  summary: string | null;
  body: string | null;
  hunk: string | null;
  isBot: boolean;
  severity: "low" | "medium" | "high" | null;
  confidence: number | null;
  clusterId: number | null;
}

/**
 * Choose up to `n` examples that show the category's range rather than one thing repeated: walk the repeated-mistake
 * groups largest first, taking each group's most typical comment, then keep cycling through the groups picking comments
 * from pull requests not used yet; finally top up with the most severe, most confident remaining comments. Identical
 * summaries (a bot posting the same thing on many lines) count once. Pure.
 */
export function pickEvidence(rows: EvidenceRow[], clusterSizes: Map<number, number>, representatives: Set<number>, n: number): EvidenceRow[] {
  const seenText = new Set<string>();
  const usable = rows.filter((r) => {
    const key = (r.summary ?? r.body ?? "").trim().toLowerCase();
    if (!key || seenText.has(key)) return false;
    seenText.add(key);
    return true;
  });
  const quality = (r: EvidenceRow) => (SEVERITY_RANK[r.severity ?? "low"] ?? 1) * 10 + (r.confidence ?? 0);
  const byQuality = [...usable].sort((a, b) => quality(b) - quality(a) || a.id - b.id);

  const chosen: EvidenceRow[] = [];
  const takenIds = new Set<number>();
  const prsUsed = new Set<number>();
  const take = (r: EvidenceRow) => {
    chosen.push(r);
    takenIds.add(r.id);
    prsUsed.add(r.prId);
  };

  const groups = [...new Set(usable.map((r) => r.clusterId).filter((c): c is number => c !== null))].sort(
    (a, b) => (clusterSizes.get(b) ?? 0) - (clusterSizes.get(a) ?? 0) || a - b,
  );
  const members = new Map(groups.map((g) => [g, byQuality.filter((r) => r.clusterId === g)]));
  // round 1: each group's most typical comment; later rounds: best comment from a PR not used yet
  for (let round = 0; chosen.length < n && round < 6; round++) {
    let progressed = false;
    for (const g of groups) {
      if (chosen.length >= n) break;
      const list = members.get(g)!.filter((r) => !takenIds.has(r.id));
      const pick = round === 0 ? (list.find((r) => representatives.has(r.id)) ?? list[0]) : list.find((r) => !prsUsed.has(r.prId));
      if (pick) {
        take(pick);
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  for (const r of byQuality) {
    if (chosen.length >= n) break;
    if (!takenIds.has(r.id) && !prsUsed.has(r.prId)) take(r);
  }
  for (const r of byQuality) {
    if (chosen.length >= n) break;
    if (!takenIds.has(r.id)) take(r);
  }
  return chosen;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);

export function toEvidence(r: EvidenceRow): EvidenceItem {
  const hunk = r.hunk ? anonymize(r.hunk.split("\n").slice(-8).join("\n")).slice(0, 600) : null;
  return {
    id: r.id,
    prNumber: r.prNumber,
    path: r.path,
    summary: anonymize(r.summary ?? clip(plainReviewText(r.body ?? ""), 160)),
    comment: anonymize(clip(plainReviewText(r.body ?? ""), 500)),
    hunk,
    isBot: r.isBot,
    severity: r.severity,
    clusterId: r.clusterId,
  };
}

/** Kept, labelled comments for a category (the label in effect, so manual corrections count). */
export function loadCategoryRows(db: Db, projectId: number, category: string): EvidenceRow[] {
  const rows = db.$client
    .prepare(
      `SELECT c.id, c.pr_id AS prId, p.number AS prNumber, c.path, a.summary, c.body, c.diff_hunk AS hunk,
              COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) AS bot,
              a.severity, a.confidence, a.cluster_id AS clusterId
       FROM comments c JOIN comment_analysis a ON a.comment_id = c.id JOIN prs p ON p.id = c.pr_id LEFT JOIN manual_labels m ON m.comment_id = c.id
       WHERE c.project_id = ? AND a.is_substantive = 1 AND TRIM(COALESCE(c.body, '')) <> '' AND COALESCE(m.category, a.category) = ?
       ORDER BY c.id`,
    )
    .all(projectId, category) as (Omit<EvidenceRow, "isBot"> & { bot: number })[];
  return rows.map(({ bot, ...r }) => ({ ...r, isBot: bot === 1 }));
}

export interface CategoryFacts {
  category: string;
  comments: number;
  prs: number;
  human: number;
  bot: number;
  /** Repeated mistakes in this category, largest first. */
  clusters: { id: number; title: string; description: string | null; comments: number; prs: number; representativeId: number | null }[];
}

/** Exact counts for a category, straight from SQL; these are what artifacts print, never numbers from the model. */
export function categoryFacts(db: Db, projectId: number, category: string): CategoryFacts {
  const c = db.$client
    .prepare(
      `SELECT COUNT(*) AS comments, COUNT(DISTINCT c.pr_id) AS prs,
              COALESCE(SUM(COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) = 1), 0) AS bot
       FROM comments c JOIN comment_analysis a ON a.comment_id = c.id LEFT JOIN manual_labels m ON m.comment_id = c.id
       WHERE c.project_id = ? AND a.is_substantive = 1 AND TRIM(COALESCE(c.body, '')) <> '' AND COALESCE(m.category, a.category) = ?`,
    )
    .get(projectId, category) as { comments: number; prs: number; bot: number };
  const clusters = db.$client
    .prepare(
      `SELECT k.id, k.title, k.description, k.representative_comment_id AS representativeId, COUNT(a.comment_id) AS comments, COUNT(DISTINCT cm.pr_id) AS prs
       FROM clusters k JOIN comment_analysis a ON a.cluster_id = k.id JOIN comments cm ON cm.id = a.comment_id
       WHERE k.project_id = ? AND k.category = ? GROUP BY k.id ORDER BY comments DESC, prs DESC, k.id`,
    )
    .all(projectId, category) as CategoryFacts["clusters"];
  return { category, comments: c.comments, prs: c.prs, human: c.comments - c.bot, bot: c.bot, clusters };
}

/** Categories that get a skill file: those with enough comments to say something specific. Unclear is never one. */
export const MIN_COMMENTS_FOR_SKILL = 3;

export function skillCategories(db: Db, projectId: number): { category: string; comments: number }[] {
  return (
    db.$client
      .prepare(
        `SELECT COALESCE(m.category, a.category) AS cat, COUNT(*) AS comments
         FROM comments c JOIN comment_analysis a ON a.comment_id = c.id LEFT JOIN manual_labels m ON m.comment_id = c.id
         WHERE c.project_id = ? AND a.is_substantive = 1 AND TRIM(COALESCE(c.body, '')) <> '' AND COALESCE(m.category, a.category) IS NOT NULL
           AND COALESCE(m.category, a.category) <> 'Unclear'
         GROUP BY cat HAVING comments >= ? ORDER BY comments DESC, cat`,
      )
      .all(projectId, MIN_COMMENTS_FOR_SKILL) as { cat: string; comments: number }[]
  ).map((r) => ({ category: r.cat, comments: r.comments }));
}
