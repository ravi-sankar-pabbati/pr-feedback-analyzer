import { and, eq, sql } from "drizzle-orm";
import { schema, type Db } from "../db";
import { numberFromUrl, type IssueCommentItem, type PrListItem, type ReviewCommentItem, type ReviewItem } from "./schemas";

const { prs, comments, syncState } = schema;

const authorType = (u: { type: string } | null) => (u?.type === "Bot" ? "Bot" : "User");

/** Upsert PRs (keyed on the GitHub PR id). Returns how many rows were written. */
export function upsertPrs(db: Db, projectId: number, items: PrListItem[]): number {
  if (!items.length) return 0;
  db.transaction((tx) => {
    for (const p of items) {
      const row = {
        id: p.id,
        projectId,
        number: p.number,
        title: p.title ?? null,
        author: p.user?.login ?? null,
        authorType: p.user ? authorType(p.user) : null,
        state: (p.merged_at ? "merged" : p.state === "open" ? "open" : "closed") as "open" | "closed" | "merged",
        createdAt: p.created_at,
        mergedAt: p.merged_at,
        closedAt: p.closed_at,
        baseBranch: p.base.ref,
        labels: p.labels.map((l) => l.name),
      };
      tx.insert(prs)
        .values(row)
        .onConflictDoUpdate({
          target: prs.id,
          // Keep enrichment columns (additions, first_review_at, ...) untouched on re-sync.
          set: {
            title: row.title,
            author: row.author,
            authorType: row.authorType,
            state: row.state,
            mergedAt: row.mergedAt,
            closedAt: row.closedAt,
            baseBranch: row.baseBranch,
            labels: row.labels,
          },
        })
        .run();
    }
  });
  return items.length;
}

/** Map of PR number -> internal PR id for every PR in the project. */
export function prIdsByNumber(db: Db, projectId: number): Map<number, number> {
  const rows = db.select({ id: prs.id, number: prs.number }).from(prs).where(eq(prs.projectId, projectId)).all();
  return new Map(rows.map((r) => [r.number, r.id]));
}

type CommentValues = typeof comments.$inferInsert;

function upsertComments(db: Db, rows: CommentValues[]): number {
  if (!rows.length) return 0;
  db.transaction((tx) => {
    for (const row of rows) {
      tx.insert(comments)
        .values(row)
        .onConflictDoUpdate({
          target: [comments.projectId, comments.type, comments.githubId],
          set: {
            body: row.body,
            updatedAt: row.updatedAt,
            author: row.author,
            authorType: row.authorType,
            path: row.path,
            line: row.line,
            diffHunk: row.diffHunk,
            reviewState: row.reviewState,
          },
        })
        .run();
    }
  });
  return rows.length;
}

export function upsertReviewComments(
  db: Db,
  projectId: number,
  items: ReviewCommentItem[],
  prIds: Map<number, number>,
): { written: number; skipped: number } {
  const rows: CommentValues[] = [];
  let skipped = 0;
  for (const c of items) {
    const prNumber = numberFromUrl(c.pull_request_url);
    const prId = prNumber === null ? undefined : prIds.get(prNumber);
    if (!prId) {
      skipped++; // comment on a PR outside the imported scope
      continue;
    }
    rows.push({
      githubId: c.id,
      projectId,
      prId,
      type: "review_comment",
      author: c.user?.login ?? null,
      authorType: c.user ? authorType(c.user) : null,
      body: c.body ?? "",
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      path: c.path ?? null,
      line: c.line ?? c.original_line ?? null,
      diffHunk: c.diff_hunk ?? null,
      inReplyToId: c.in_reply_to_id ?? null,
      htmlUrl: c.html_url ?? null,
    });
  }
  return { written: upsertComments(db, rows), skipped };
}

export function upsertIssueComments(
  db: Db,
  projectId: number,
  items: IssueCommentItem[],
  prIds: Map<number, number>,
): { written: number; skipped: number } {
  const rows: CommentValues[] = [];
  let skipped = 0;
  for (const c of items) {
    // Issue comments and PR conversation comments share this endpoint; keep only those on imported PRs.
    const n = numberFromUrl(c.issue_url);
    const prId = n === null ? undefined : prIds.get(n);
    if (!prId) {
      skipped++;
      continue;
    }
    rows.push({
      githubId: c.id,
      projectId,
      prId,
      type: "issue",
      author: c.user?.login ?? null,
      authorType: c.user ? authorType(c.user) : null,
      body: c.body ?? "",
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      htmlUrl: c.html_url ?? null,
    });
  }
  return { written: upsertComments(db, rows), skipped };
}

export function upsertReviews(db: Db, projectId: number, prId: number, items: ReviewItem[]): number {
  return upsertComments(
    db,
    items
      .filter((r) => r.state !== "PENDING")
      .map((r) => ({
        githubId: r.id,
        projectId,
        prId,
        type: "review" as const,
        author: r.user?.login ?? null,
        authorType: r.user ? authorType(r.user) : null,
        body: r.body ?? "",
        createdAt: r.submitted_at ?? null,
        updatedAt: r.submitted_at ?? null,
        reviewState: r.state,
        htmlUrl: r.html_url ?? null,
      })),
  );
}

export function setPrSize(db: Db, prId: number, size: { additions: number; deletions: number; changedFiles: number }) {
  db.update(prs).set(size).where(eq(prs.id, prId)).run();
}

/**
 * Approximate time to first review: the earliest comment (or review) by a human who is not the PR author.
 * Bots are excluded because they respond within seconds, which would make the metric meaningless.
 * Returns the number of PRs updated.
 */
export function recomputeFirstReview(db: Db, projectId: number): number {
  const result = db.run(sql`
    UPDATE prs SET first_review_at = (
      SELECT MIN(c.created_at) FROM comments c
      WHERE c.pr_id = prs.id
        AND c.created_at IS NOT NULL
        AND COALESCE(c.author_type, 'User') <> 'Bot'
        AND c.author IS NOT NULL AND c.author <> COALESCE(prs.author, '')
        AND NOT (c.type = 'review' AND c.review_state = 'PENDING')
    )
    WHERE prs.project_id = ${projectId}`);
  return result.changes;
}

export function getSyncState(db: Db, projectId: number) {
  return db.select().from(syncState).where(eq(syncState.projectId, projectId)).get();
}

export function saveSyncState(
  db: Db,
  projectId: number,
  patch: { lastSyncedAt?: string; etags?: Record<string, string> },
) {
  const existing = getSyncState(db, projectId);
  const etags = { ...(existing?.etags ?? {}), ...(patch.etags ?? {}) };
  db.insert(syncState)
    .values({ projectId, lastSyncedAt: patch.lastSyncedAt ?? existing?.lastSyncedAt ?? null, etags })
    .onConflictDoUpdate({
      target: syncState.projectId,
      set: { lastSyncedAt: patch.lastSyncedAt ?? existing?.lastSyncedAt ?? null, etags },
    })
    .run();
}

export function countPrs(db: Db, projectId: number): number {
  return db.select({ n: sql<number>`count(*)` }).from(prs).where(eq(prs.projectId, projectId)).get()?.n ?? 0;
}

/** Internal PR ids that still lack size data (for resumable enrichment). */
export function prsNeedingEnrichment(db: Db, projectId: number): { id: number; number: number }[] {
  return db
    .select({ id: prs.id, number: prs.number })
    .from(prs)
    .where(and(eq(prs.projectId, projectId), sql`${prs.additions} IS NULL`))
    .orderBy(sql`${prs.number} DESC`)
    .all();
}
