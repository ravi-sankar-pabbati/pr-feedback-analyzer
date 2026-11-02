import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "../../db";
import { ApiError } from "../../errors";
import { GithubClient, RateLimitedError } from "../../github/client";
import type { ImportFilters } from "../../github/estimate";
import {
  issueCommentItem,
  prDetail,
  prListItem,
  reviewCommentItem,
  reviewItem,
  type PrListItem,
} from "../../github/schemas";
import * as store from "../../github/store";
import { getSecret } from "../../settings";
import { registerJob } from "../registry";
import type { JobContext } from "../types";

export type ExtractStage = "prs" | "review_comments" | "issue_comments" | "finalize" | "enrich" | "done";

export interface StageStatus {
  status: "queued" | "running" | "done" | "skipped";
  /** Rows fetched/written in this stage. */
  fetched: number;
  page: number;
  pages: number | null;
}

export interface ExtractState {
  stage: ExtractStage;
  /** Next page to request in the current stage. */
  page: number;
  /** Time the run started; becomes `last_synced_at` so activity during the run isn't missed next sync. */
  startedAt: string;
  /** Comments are fetched `since` this moment (oldest imported PR, or the previous sync time). */
  scopeStart: string | null;
  skippedOutOfScope: number;
  callsMade: number;
  stages: Record<"prs" | "review_comments" | "issue_comments" | "enrich", StageStatus>;
}

export interface ExtractPayload {
  mode: "import" | "sync";
  filters?: ImportFilters;
  enrich?: boolean;
  /** Call estimate shown to the user; used as the progress denominator. */
  estimatedCalls?: number;
}

const blankStage = (): StageStatus => ({ status: "queued", fetched: 0, page: 0, pages: null });

function initialState(payload: ExtractPayload, now: Date): ExtractState {
  return {
    stage: "prs",
    page: 1,
    startedAt: now.toISOString(),
    scopeStart: null,
    skippedOutOfScope: 0,
    callsMade: 0,
    stages: {
      prs: blankStage(),
      review_comments: blankStage(),
      issue_comments: blankStage(),
      enrich: { ...blankStage(), status: payload.enrich ? "queued" : "skipped" },
    },
  };
}

export interface ExtractDeps {
  db: Db;
  makeClient: () => GithubClient;
  now?: () => Date;
}

const iso = (d: string) => (d.length === 10 ? `${d}T00:00:00Z` : d);

export function createExtractHandler(deps: ExtractDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());

  return async function extract(ctx: JobContext): Promise<void> {
    if (ctx.projectId === null) throw new Error("Extract job needs a project.");
    const projectId = ctx.projectId;
    const project = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get();
    if (!project?.owner || !project.name) throw new Error("Project not found.");

    const payload = ctx.payload as unknown as ExtractPayload;
    const filters = payload.filters ?? {};
    const sync = payload.mode === "sync";
    const base = `/repos/${project.owner}/${project.name}`;
    const state: ExtractState = (ctx.checkpoint as ExtractState | null) ?? initialState(payload, now());
    const syncState = store.getSyncState(db, projectId);
    const lastSynced = syncState?.lastSyncedAt ?? null;
    if (sync && !lastSynced) throw new Error("Nothing to sync yet; run a full import first.");

    const client = deps.makeClient();
    await client.fetchQuota(); // free call; aligns local tracking with GitHub

    const publish = () => {
      const q = client.tracker.get();
      ctx.setDetails({
        stages: state.stages,
        quota: { limit: q.limit, remaining: q.remaining, resetAt: q.resetAt?.toISOString() ?? null },
        authenticated: client.authenticated,
        skippedOutOfScope: state.skippedOutOfScope,
      });
      ctx.reportProgress(state.callsMade, Math.max(payload.estimatedCalls ?? 0, state.callsMade));
    };

    /** One successful API call: persist progress, then honor pause/cancel. */
    const advance = (stage: keyof ExtractState["stages"], pageDone: number, lastPage: number | null, rows: number) => {
      const s = state.stages[stage];
      s.status = "running";
      s.page = pageDone;
      s.pages = lastPage ?? s.pages;
      s.fetched += rows;
      state.callsMade += 1;
      publish();
    };

    const parseItems = <T>(schemaOf: z.ZodType<T>, raw: unknown, label: string): T[] => {
      const out: T[] = [];
      for (const item of Array.isArray(raw) ? raw : []) {
        const parsed = schemaOf.safeParse(item);
        if (parsed.success) out.push(parsed.data);
        else ctx.recordFailure(label, parsed.error);
      }
      return out;
    };

    try {
      publish();

      // ---------------------------------------------------------------- 1. pull requests
      if (state.stage === "prs") {
        const s = state.stages.prs;
        s.status = "running";
        const since = !sync && filters.since ? iso(filters.since) : null;
        const maxPrs = !sync ? (filters.maxPrs ?? null) : null;

        for (;;) {
          const useEtag = sync && state.page === 1;
          const res = await client.get(`${base}/pulls`, {
            params: {
              state: "all",
              sort: sync ? "updated" : "created",
              direction: "desc",
              per_page: 100,
              page: state.page,
              base: !sync ? (filters.baseBranch ?? undefined) : undefined,
            },
            etag: useEtag ? syncState?.etags?.["pulls:sync"] : undefined,
          });

          if (res.notModified) {
            // Nothing changed since the last sync (any comment activity bumps the PR's updated_at).
            advance("prs", 1, 1, 0);
            s.status = "done";
            state.stage = "done";
            break;
          }

          let items = parseItems<PrListItem>(prListItem, res.data, "pull request");
          let reachedEnd = res.nextPage === null;
          if (since) {
            const inRange = items.filter((p) => p.created_at >= since);
            if (inRange.length < items.length) reachedEnd = true;
            items = inRange;
          }
          if (sync && lastSynced) {
            const fresh = items.filter((p) => p.updated_at >= lastSynced);
            if (fresh.length < items.length) reachedEnd = true;
            items = fresh;
          }
          if (maxPrs !== null && s.fetched + items.length >= maxPrs) {
            items = items.slice(0, maxPrs - s.fetched);
            reachedEnd = true;
          }

          store.upsertPrs(db, projectId, items);
          if (!sync) for (const p of items) if (!state.scopeStart || p.created_at < state.scopeStart) state.scopeStart = p.created_at;
          if (useEtag && res.etag) store.saveSyncState(db, projectId, { etags: { "pulls:sync": res.etag } });

          advance("prs", state.page, res.lastPage ?? (res.nextPage ? null : state.page), items.length);
          if (reachedEnd) {
            if (sync) state.scopeStart = lastSynced;
            s.status = "done";
            s.pages = state.page;
            state.stage = s.fetched === 0 ? "done" : "review_comments";
            state.page = 1;
            ctx.commit({ ...state });
            break;
          }
          state.page += 1;
          ctx.commit({ ...state });
        }
      }

      // ------------------------------------------- 2 & 3. repo-level comment endpoints
      for (const stage of ["review_comments", "issue_comments"] as const) {
        if (state.stage !== stage) continue;
        const s = state.stages[stage];
        s.status = "running";
        const prIds = store.prIdsByNumber(db, projectId);
        const path = stage === "review_comments" ? "/pulls/comments" : "/issues/comments";

        for (;;) {
          const res = await client.get(`${base}${path}`, {
            params: {
              sort: "created",
              direction: "asc",
              since: state.scopeStart ?? undefined,
              per_page: 100,
              page: state.page,
            },
          });
          const result =
            stage === "review_comments"
              ? store.upsertReviewComments(db, projectId, parseItems(reviewCommentItem, res.data, "review comment"), prIds)
              : store.upsertIssueComments(db, projectId, parseItems(issueCommentItem, res.data, "issue comment"), prIds);
          state.skippedOutOfScope += result.skipped;
          advance(stage, state.page, res.lastPage ?? (res.nextPage ? null : state.page), result.written);

          if (res.nextPage === null) {
            s.status = "done";
            s.pages = state.page;
            state.stage = stage === "review_comments" ? "issue_comments" : "finalize";
            state.page = 1;
            ctx.commit({ ...state });
            break;
          }
          state.page += 1;
          ctx.commit({ ...state });
        }
      }

      // ------------------------------------------------------------- 4. derived data
      if (state.stage === "finalize") {
        store.recomputeFirstReview(db, projectId);
        state.stage = payload.enrich ? "enrich" : "done";
        state.page = 1;
        ctx.commit({ ...state });
      }

      // ------------------------------------------------ 5. optional enrichment (A12)
      if (state.stage === "enrich") {
        const s = state.stages.enrich;
        s.status = "running";
        const pending = store.prsNeedingEnrichment(db, projectId);
        s.pages = s.fetched + pending.length;
        for (const pr of pending) {
          try {
            // Reviews first: a PR only counts as enriched once its size is stored, so a pause between
            // the two calls simply redoes this PR on resume.
            const reviews = await client.get(`${base}/pulls/${pr.number}/reviews`, { params: { per_page: 100 } });
            state.callsMade += 1;
            store.upsertReviews(db, projectId, pr.id, parseItems(reviewItem, reviews.data, "review"));
            const detail = await client.get(`${base}/pulls/${pr.number}`);
            state.callsMade += 1;
            const d = prDetail.parse(detail.data);
            store.setPrSize(db, pr.id, { additions: d.additions, deletions: d.deletions, changedFiles: d.changed_files });
            s.fetched += 1;
            s.page = s.fetched;
          } catch (err) {
            if (err instanceof RateLimitedError || err instanceof ApiError) throw err;
            ctx.recordFailure(`PR #${pr.number} enrichment`, err);
          }
          publish();
          ctx.commit({ ...state });
        }
        store.recomputeFirstReview(db, projectId);
        s.status = "done";
        db.update(schema.projects).set({ isEnriched: 1 }).where(eq(schema.projects.id, projectId)).run();
        state.stage = "done";
        ctx.commit({ ...state });
      }

      // ----------------------------------------------------------------------- done
      store.saveSyncState(db, projectId, { lastSyncedAt: state.startedAt });
      db.update(schema.projects)
        .set({ authMode: client.authenticated ? "token" : "anonymous" })
        .where(eq(schema.projects.id, projectId))
        .run();
      for (const s of Object.values(state.stages)) if (s.status === "queued") s.status = "skipped";
      publish();
      ctx.log(
        "info",
        `Import finished: ${state.stages.prs.fetched} PRs, ${state.stages.review_comments.fetched} review comments, ` +
          `${state.stages.issue_comments.fetched} issue comments (${state.skippedOutOfScope} outside scope skipped), ` +
          `${state.callsMade} API calls.`,
      );
    } catch (err) {
      if (err instanceof RateLimitedError) {
        publish();
        ctx.pauseUntil(
          new Date(err.resetAt.getTime() + 2000),
          `${err.message} Waiting for the quota to reset.`,
          { ...state },
        );
      }
      throw err;
    }
  };
}

/** Default wiring used by the worker. */
export function registerExtractJob(): void {
  registerJob(
    "extract",
    createExtractHandler({
      db: getDb(),
      makeClient: () => new GithubClient({ token: getSecret("github.token") }),
    }),
  );
}
