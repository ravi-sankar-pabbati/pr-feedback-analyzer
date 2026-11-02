import type { Db } from "../db";
import { ApiError } from "../errors";
import { assignableCategories } from "../explorer/service";
import { mulberry32 } from "../taxonomy/sampling";
import { plainReviewText } from "../text";

export type ValidationKind = "category" | "bot";
export const DEFAULT_SAMPLE_SIZE = 100;
export const TARGETS = { agreement: 0.8, botPrecision: 0.95, usableShare: 0.7, minReviewers: 2, minClusters: 5 } as const;

/** 95% Wilson score interval for a proportion; honest about how little 100 labels can prove. */
export function wilson(successes: number, n: number): { low: number; high: number } | null {
  if (n === 0) return null;
  const z = 1.96;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

// ------------------------------------------------------------------------------ sampling

interface Candidate {
  id: number;
  value: string;
}

function candidates(db: Db, projectId: number, kind: ValidationKind): Candidate[] {
  if (kind === "category") {
    // The model's own label (not a manual correction), for comments that have one.
    return db.$client
      .prepare(
        `SELECT c.id, a.category AS value FROM comments c JOIN comment_analysis a ON a.comment_id = c.id
         WHERE c.project_id = ? AND a.is_substantive = 1 AND TRIM(COALESCE(c.body, '')) <> '' AND a.category IS NOT NULL ORDER BY c.id`,
      )
      .all(projectId) as Candidate[];
  }
  return (
    db.$client
      .prepare(
        `SELECT c.id FROM comments c JOIN comment_analysis a ON a.comment_id = c.id
         WHERE c.project_id = ? AND a.is_substantive = 1 AND TRIM(COALESCE(c.body, '')) <> '' AND COALESCE(a.is_ai_generated, CASE WHEN c.author_type = 'Bot' THEN 1 ELSE 0 END) = 1 ORDER BY c.id`,
      )
      .all(projectId) as { id: number }[]
  ).map((r) => ({ id: r.id, value: "bot" }));
}

const latestBatch = (db: Db, projectId: number, kind: ValidationKind): number =>
  (db.$client.prepare("SELECT COALESCE(MAX(batch), 0) AS b FROM validation_samples WHERE project_id = ? AND kind = ?").get(projectId, kind) as { b: number }).b;

/** Draw a new random sample (a fresh batch). Seeded by project, kind and batch number, so it is reproducible but differs each time. */
export function startSample(db: Db, projectId: number, kind: ValidationKind, size = DEFAULT_SAMPLE_SIZE): { batch: number; size: number } {
  const pool = candidates(db, projectId, kind);
  if (pool.length === 0) {
    throw new ApiError("nothing_to_sample", kind === "category" ? "No classified comments to sample yet. Run classification first." : "No comments are flagged as AI/bot yet. Run the filter step first.", 409);
  }
  const n = Math.min(Math.max(Math.floor(size), 5), 500, pool.length);
  const batch = latestBatch(db, projectId, kind) + 1;
  const rand = mulberry32(projectId * 1009 + (kind === "bot" ? 7 : 3) * 131 + batch * 17);
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const insert = db.$client.prepare("INSERT INTO validation_samples (project_id, kind, batch, comment_id, model_value) VALUES (?, ?, ?, ?, ?)");
  db.$client.transaction(() => {
    for (const c of shuffled.slice(0, n)) insert.run(projectId, kind, batch, c.id, c.value);
  })();
  return { batch, size: n };
}

// ------------------------------------------------------------------------------ labelling (blind)

/** What the labeller sees. Deliberately has no category, summary, confidence or severity from the model. */
export interface BlindItem {
  sampleId: number;
  prNumber: number;
  type: "issue" | "review_comment" | "review";
  path: string | null;
  line: number | null;
  body: string;
  diffHunk: string | null;
  /** Shown only for the bot check, where the author account is the thing being judged. */
  author: string | null;
  url: string | null;
}

export interface Progress {
  batch: number;
  total: number;
  labelled: number;
  skipped: number;
}

export function progress(db: Db, projectId: number, kind: ValidationKind): Progress {
  const batch = latestBatch(db, projectId, kind);
  if (batch === 0) return { batch: 0, total: 0, labelled: 0, skipped: 0 };
  const r = db.$client
    .prepare("SELECT COUNT(*) AS total, SUM(human_value IS NOT NULL) AS labelled, SUM(skipped) AS skipped FROM validation_samples WHERE project_id = ? AND kind = ? AND batch = ?")
    .get(projectId, kind, batch) as { total: number; labelled: number | null; skipped: number | null };
  return { batch, total: r.total, labelled: r.labelled ?? 0, skipped: r.skipped ?? 0 };
}

export function nextItem(db: Db, projectId: number, kind: ValidationKind): BlindItem | null {
  const batch = latestBatch(db, projectId, kind);
  if (batch === 0) return null;
  const r = db.$client
    .prepare(
      `SELECT v.id AS sampleId, p.number AS prNumber, c.type, c.path, c.line, c.body, c.diff_hunk AS diffHunk, c.author, c.html_url AS url
       FROM validation_samples v JOIN comments c ON c.id = v.comment_id JOIN prs p ON p.id = c.pr_id
       WHERE v.project_id = ? AND v.kind = ? AND v.batch = ? AND v.human_value IS NULL ORDER BY v.id LIMIT 1`,
    )
    .get(projectId, kind, batch) as (Omit<BlindItem, "body" | "author"> & { body: string | null; author: string | null }) | undefined;
  if (!r) return null;
  return { ...r, body: plainReviewText(r.body ?? ""), author: kind === "bot" ? r.author : null };
}

export const SKIP = "(skipped)";

/** Record a label (or a skip) for a sampled comment. Category labels must come from the project's taxonomy. */
export function submitLabel(db: Db, projectId: number, sampleId: number, value: string | null): void {
  const row = db.$client.prepare("SELECT kind, batch, human_value FROM validation_samples WHERE id = ? AND project_id = ?").get(sampleId, projectId) as
    | { kind: ValidationKind; batch: number; human_value: string | null }
    | undefined;
  if (!row) throw new ApiError("not_found", "That sample item doesn't exist.", 404);
  if (row.batch !== latestBatch(db, projectId, row.kind)) throw new ApiError("old_batch", "That sample was replaced by a newer one.", 409);
  let human: string | null = null;
  if (value !== null) {
    if (row.kind === "bot") {
      if (value !== "bot" && value !== "human") throw new ApiError("invalid_label", 'Answer "bot" or "human".', 400);
      human = value;
    } else {
      human = assignableCategories(db, projectId).find((n) => n.toLowerCase() === value.trim().toLowerCase()) ?? null;
      if (!human) throw new ApiError("unknown_category", `"${value}" isn't a category in this project's taxonomy.`, 400);
    }
  }
  db.$client
    .prepare("UPDATE validation_samples SET human_value = ?, skipped = ?, labeled_at = ? WHERE id = ?")
    .run(human ?? SKIP, human === null ? 1 : 0, new Date().toISOString(), sampleId);
}

/** Take back a label (for a mis-click): the item returns to the queue. */
export function undoLabel(db: Db, projectId: number, sampleId: number): void {
  db.$client.prepare("UPDATE validation_samples SET human_value = NULL, skipped = 0, labeled_at = NULL WHERE id = ? AND project_id = ?").run(sampleId, projectId);
}

// ------------------------------------------------------------------------------ results

export interface AgreementResult {
  kind: ValidationKind;
  batch: number;
  sampled: number;
  /** Labelled and not skipped: the denominator. */
  counted: number;
  skipped: number;
  agreed: number;
  /** null until something has been labelled. */
  agreement: number | null;
  interval: { low: number; high: number } | null;
  meetsTarget: boolean | null;
  /** Per category the model assigned: how many of those the person agreed with. */
  perCategory: { category: string; n: number; agreed: number; agreement: number }[];
  /** The most frequent disagreements, model answer to human answer. */
  confusions: { model: string; human: string; count: number }[];
  /** Bot check only: the accounts that were wrongly flagged as AI. */
  falsePositiveAuthors: { author: string; count: number }[];
}

export function results(db: Db, projectId: number, kind: ValidationKind): AgreementResult {
  const batch = latestBatch(db, projectId, kind);
  const rows =
    batch === 0
      ? []
      : (db.$client
          .prepare(
            `SELECT v.model_value AS model, v.human_value AS human, v.skipped, c.author
             FROM validation_samples v JOIN comments c ON c.id = v.comment_id WHERE v.project_id = ? AND v.kind = ? AND v.batch = ?`,
          )
          .all(projectId, kind, batch) as { model: string; human: string | null; skipped: number; author: string | null }[]);
  const done = rows.filter((r) => r.human !== null && !r.skipped);
  const agreed = done.filter((r) => r.human === r.model).length;

  const per = new Map<string, { n: number; agreed: number }>();
  const conf = new Map<string, number>();
  const fp = new Map<string, number>();
  for (const r of done) {
    const p = per.get(r.model) ?? { n: 0, agreed: 0 };
    p.n++;
    if (r.human === r.model) p.agreed++;
    per.set(r.model, p);
    if (r.human !== r.model) {
      conf.set(`${r.model}\u0000${r.human}`, (conf.get(`${r.model}\u0000${r.human}`) ?? 0) + 1);
      if (kind === "bot") fp.set(r.author ?? "(unknown)", (fp.get(r.author ?? "(unknown)") ?? 0) + 1);
    }
  }
  const agreement = done.length ? agreed / done.length : null;
  const target = kind === "category" ? TARGETS.agreement : TARGETS.botPrecision;
  return {
    kind,
    batch,
    sampled: rows.length,
    counted: done.length,
    skipped: rows.filter((r) => r.skipped).length,
    agreed,
    agreement,
    interval: wilson(agreed, done.length),
    meetsTarget: agreement === null ? null : agreement >= target,
    perCategory: [...per].map(([category, v]) => ({ category, n: v.n, agreed: v.agreed, agreement: v.agreed / v.n })).sort((a, b) => b.n - a.n || a.category.localeCompare(b.category)),
    confusions: [...conf]
      .map(([k, count]) => ({ model: k.split("\u0000")[0], human: k.split("\u0000")[1], count }))
      .sort((a, b) => b.count - a.count || a.model.localeCompare(b.model))
      .slice(0, 8),
    falsePositiveAuthors: [...fp].map(([author, count]) => ({ author, count })).sort((a, b) => b.count - a.count || a.author.localeCompare(b.author)).slice(0, 8),
  };
}

const csv = (v: unknown): string => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function validationCsv(db: Db, projectId: number, kind: ValidationKind): string {
  const batch = latestBatch(db, projectId, kind);
  const rows = db.$client
    .prepare(
      `SELECT v.id, p.number AS pr, c.path, v.model_value AS model, v.human_value AS human, v.skipped, c.html_url AS url
       FROM validation_samples v JOIN comments c ON c.id = v.comment_id JOIN prs p ON p.id = c.pr_id
       WHERE v.project_id = ? AND v.kind = ? AND v.batch = ? ORDER BY v.id`,
    )
    .all(projectId, kind, batch) as { id: number; pr: number; path: string | null; model: string; human: string | null; skipped: number; url: string | null }[];
  const head = ["sample_id", "pr", "path", "system_answer", "your_answer", "agree", "link"];
  return [head.join(","), ...rows.map((r) => [r.id, r.pr, r.path, r.model, r.human, r.human === null || r.skipped ? "" : r.human === r.model ? "yes" : "no", r.url].map(csv).join(","))].join("\n") + "\n";
}

// ------------------------------------------------------------------------------ skill ratings

export type Rating = "usable" | "minor_edits" | "unusable";
const RATINGS: Rating[] = ["usable", "minor_edits", "unusable"];

export function rateSkill(db: Db, projectId: number, slug: string, reviewer: string, rating: Rating, notes?: string | null): void {
  const name = reviewer.trim();
  if (name.length < 2 || name.length > 60) throw new ApiError("invalid_reviewer", "Enter the reviewer's name (2-60 characters).", 400);
  if (!RATINGS.includes(rating)) throw new ApiError("invalid_rating", "Rating must be usable, minor_edits or unusable.", 400);
  const exists = db.$client.prepare("SELECT 1 FROM artifacts WHERE project_id = ? AND kind = 'skill' AND slug = ?").get(projectId, slug);
  if (!exists) throw new ApiError("not_found", "That skill file doesn't exist.", 404);
  db.$client
    .prepare(
      `INSERT INTO skill_ratings (project_id, slug, reviewer, rating, notes) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(project_id, slug, reviewer) DO UPDATE SET rating = excluded.rating, notes = excluded.notes, rated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .run(projectId, slug, name, rating, notes?.trim() || null);
}

export function clearRating(db: Db, projectId: number, slug: string, reviewer: string): void {
  db.$client.prepare("DELETE FROM skill_ratings WHERE project_id = ? AND slug = ? AND reviewer = ?").run(projectId, slug, reviewer.trim());
}

export interface SkillRatingSummary {
  skills: { slug: string; ratings: { reviewer: string; rating: Rating; notes: string | null }[]; reviewers: number; passes: boolean | null }[];
  /** Skill files that have at least the required number of reviewers. */
  assessed: number;
  passing: number;
  totalSkills: number;
  /** passing / totalSkills: files nobody has rated count against the target. */
  usableShare: number | null;
  reviewerNames: string[];
  meetsTarget: boolean | null;
}

/**
 * A skill file passes when at least two reviewers rated it and every reviewer called it "usable" or "needs minor edits".
 * The share is taken over all skill files, so unrated files count against the 70% target instead of being ignored.
 */
export function ratingSummary(db: Db, projectId: number): SkillRatingSummary {
  const slugs = (db.$client.prepare("SELECT DISTINCT slug FROM artifacts WHERE project_id = ? AND kind = 'skill' ORDER BY slug").all(projectId) as { slug: string }[]).map((r) => r.slug);
  const rows = db.$client.prepare("SELECT slug, reviewer, rating, notes FROM skill_ratings WHERE project_id = ? ORDER BY reviewer").all(projectId) as { slug: string; reviewer: string; rating: Rating; notes: string | null }[];
  const skills = slugs.map((slug) => {
    const ratings = rows.filter((r) => r.slug === slug).map(({ reviewer, rating, notes }) => ({ reviewer, rating, notes }));
    const enough = ratings.length >= TARGETS.minReviewers;
    return { slug, ratings, reviewers: ratings.length, passes: enough ? ratings.every((r) => r.rating !== "unusable") : null };
  });
  const passing = skills.filter((s) => s.passes === true).length;
  const total = skills.length;
  const share = total ? passing / total : null;
  return {
    skills,
    assessed: skills.filter((s) => s.passes !== null).length,
    passing,
    totalSkills: total,
    usableShare: share,
    reviewerNames: [...new Set(rows.map((r) => r.reviewer))],
    meetsTarget: share === null ? null : share >= TARGETS.usableShare,
  };
}
