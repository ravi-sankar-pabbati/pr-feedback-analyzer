import { GithubClient, RateLimitedError } from "./client";
import { estimateDuration } from "./rate-limit";
import { searchCount } from "./schemas";
import type { RepoRef } from "./repo-url";

export interface ImportFilters {
  /** ISO date (YYYY-MM-DD or full ISO); only PRs created on/after this are imported. */
  since?: string | null;
  maxPrs?: number | null;
  baseBranch?: string | null;
}

export interface ImportEstimate {
  prsInScope: number;
  reviewComments: number;
  issueComments: number;
  /** Start of the effective scope (oldest PR creation date), when known. */
  scopeStart: string | null;
  calls: { prs: number; reviewComments: number; issueComments: number; enrichment: number };
  totalCalls: number;
  quota: { limit: number; remaining: number; resetAt: string | null; authenticated: boolean };
  /** Seconds of wall-clock time, including waiting for hourly resets. */
  estimatedSeconds: number;
  waitSeconds: number;
  /** True when counts are upper bounds or came from a fallback. */
  approximate: boolean;
  notes: string[];
}

const iso = (d: string) => (d.length === 10 ? `${d}T00:00:00Z` : d);

/**
 * Estimate how many REST calls an import will need, before running it (PRD A10).
 * Costs ~3 core requests (comment counts via `per_page=1` + Link header) and 1-2 search requests
 * (separate quota). Counts of issue comments are upper bounds (the endpoint includes non-PR issues).
 */
export async function estimateImport(
  client: GithubClient,
  ref: RepoRef,
  filters: ImportFilters,
  enrich: boolean,
  now: Date = new Date(),
): Promise<ImportEstimate> {
  const notes: string[] = [];
  let approximate = false;
  const repoPath = `/repos/${ref.owner}/${ref.repo}`;

  await client.fetchQuota();

  // --- how many PRs, and where does the scope start? -------------------------------
  const quals = [`repo:${ref.owner}/${ref.repo}`, "is:pr"];
  if (filters.since) quals.push(`created:>=${filters.since.slice(0, 10)}`);
  if (filters.baseBranch) quals.push(`base:${filters.baseBranch}`);
  const q = quals.join(" ");

  let totalPrs: number;
  let scopeStart: string | null = filters.since ? iso(filters.since) : null;
  try {
    const first = await client.get(`/search/issues`, { params: { q, per_page: 1 } });
    totalPrs = searchCount.parse(first.data).total_count;
    const max = filters.maxPrs ?? null;
    if (max && totalPrs > max) {
      if (max <= 1000) {
        const nth = await client.get(`/search/issues`, {
          params: { q, sort: "created", order: "desc", per_page: 1, page: max },
        });
        const created = searchCount.parse(nth.data).items[0]?.created_at ?? null;
        if (created && (!scopeStart || created > scopeStart)) scopeStart = created;
      } else {
        approximate = true;
        notes.push("Max PRs above 1,000 can't be located precisely; comment counts cover the whole date range.");
      }
    }
  } catch (err) {
    if (err instanceof RateLimitedError) throw err;
    // Search unavailable: fall back to counting PRs through the core endpoint (ignores date/branch filters).
    approximate = true;
    notes.push("GitHub search was unavailable, so PR counts ignore date and branch filters (upper bound).");
    const res = await client.get<unknown[]>(`${repoPath}/pulls`, { params: { state: "all", per_page: 1 } });
    totalPrs = res.lastPage ?? res.data.length;
  }
  const prsInScope = filters.maxPrs ? Math.min(totalPrs, filters.maxPrs) : totalPrs;

  // --- comment volumes since the start of scope --------------------------------------
  const countVia = async (path: string) => {
    const res = await client.get<unknown[]>(`${repoPath}${path}`, {
      params: { per_page: 1, since: scopeStart ?? undefined },
    });
    return res.lastPage ?? res.data.length;
  };
  const reviewComments = await countVia("/pulls/comments");
  const issueComments = await countVia("/issues/comments");
  if (issueComments > 0) {
    approximate = true;
    notes.push("Issue-comment count includes comments on non-PR issues, so it is an upper bound.");
  }

  // --- calls and time -------------------------------------------------------------------
  const pages = (n: number) => (n > 0 ? Math.ceil(n / 100) : 0);
  const calls = {
    prs: Math.max(1, pages(prsInScope)),
    reviewComments: Math.max(1, pages(reviewComments)),
    issueComments: Math.max(1, pages(issueComments)),
    enrichment: enrich ? prsInScope * 2 : 0,
  };
  const totalCalls = calls.prs + calls.reviewComments + calls.issueComments + calls.enrichment;
  const quota = client.tracker.get();
  const dur = estimateDuration({
    calls: totalCalls,
    remaining: quota.remaining,
    limit: quota.limit,
    resetAt: quota.resetAt,
    now,
  });

  return {
    prsInScope,
    reviewComments,
    issueComments,
    scopeStart,
    calls,
    totalCalls,
    quota: {
      limit: quota.limit,
      remaining: quota.remaining,
      resetAt: quota.resetAt?.toISOString() ?? null,
      authenticated: client.authenticated,
    },
    estimatedSeconds: dur.seconds,
    waitSeconds: dur.waitSeconds,
    approximate,
    notes,
  };
}
