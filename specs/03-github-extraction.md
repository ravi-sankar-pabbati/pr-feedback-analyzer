# 03 GitHub extraction (anonymous + token)

**PRD:** Module A (A1-A14), data completeness table, risks on rate limits
**Depends on:** 01, 02

## Goal
An `extract` job that imports PRs and comments for a public repo within the anonymous 60 req/hr limit, resumably and idempotently, with an optional token mode and optional enrichment.

## Tasks
1. **Repo URL parser/validator** (A1): accept `https://github.com/{owner}/{repo}` (tolerate trailing slash, `.git`); one `GET /repos/{owner}/{repo}` to confirm it exists and is public. Distinct errors: not found/private, rate-limited, malformed.
2. **GitHub client wrapper** around Octokit with throttling + retry plugins. Auth mode chosen from stored token (A2, A3). Never log the token.
3. **Rate-limit tracker** (A9): read `/rate_limit` (free), track remaining/reset from response headers, expose `getQuota()`. Pure, injectable-clock module for testing.
4. **Call estimator** (A10): given repo stats and filters, estimate calls for
   - PR list: `ceil(prs/100)`
   - review comments: `ceil(n/100)` (use repo-level `/pulls/comments`)
   - issue comments: `ceil(n/100)` (`/issues/comments`, keep only PR-linked)
   - optional enrichment: ~1 call per PR for details (+ reviews)
   and the wall-clock time including hourly waits. Counts are approximate (use the PR total from search/list headers); show as a range.
5. **Extract handler**: stages in order (PR list, review comments, issue comments), each paginated at 100/page with a persisted cursor (A4, A5, A11). Honor filters: date range, max PRs, base branch (A14). Use the `since` param on comment endpoints where possible.
6. **Mapping** (A6, A7): normalize to `prs` / `comments`; author type from `user.type`; `first_review_at` approximated as the earliest non-author comment; store labels as JSON. Skip issue comments not attached to a PR.
7. **Idempotent upserts** (A8) keyed on GitHub id + `project_id`; re-runs create zero duplicates.
8. **Quota exhaustion** (A11): when remaining hits 0, set `paused_until = reset`, checkpoint, and let the job runner resume automatically.
9. **Incremental sync** (A13): "Sync now" uses stored `since` / ETag (conditional requests; 304s don't count against quota).
10. **Enrichment job stage** (A12, optional): per-PR detail (additions, deletions, changed_files) and reviews (state -> `comments` rows of type `review`); resolved-thread status via GraphQL only in token mode. Runs as a separate, cancellable stage the user opts into; the quota estimate is shown first.
11. Fixture-based tests: recorded GitHub responses for a small repo, including pagination, 304, a 403 rate-limit, and a mid-run reset.

## Acceptance criteria
- Anonymous import of a ~300-PR public repo completes unattended, pausing and resuming across quota resets (acceptance #1).
- Second run produces zero new rows (acceptance #2); sync after new activity adds only the delta.
- Estimator output is within a reasonable margin of actual calls used (record both in tests).
- Token mode uses the higher limit and (if enrichment is on) fills size/review fields (acceptance #1b).
- A malformed or private repo yields an actionable error message (D15).

## Out of scope
UI (spec 04). Metrics (spec 05).

---

## Implementation notes (built)

**Status:** done. 35 tests (fake GitHub server with pagination, ETags, quota windows, overlapping comment ids) plus a live run against `getsentry/sentry`.

**Decisions and deviations from the PRD**
- **Plain `fetch` instead of Octokit.** The job must persist state and pause until the quota resets rather than sleep in-process, which the Octokit throttling plugin does not allow. A ~150-line client (`src/server/github/client.ts`) gives full control over headers, ETags, 5xx retry and typed errors, and is trivially testable with an injected `fetch`. GraphQL (resolved-thread status, token mode only) is **not built**; it is the one unbuilt part of A12.
- **Anonymous 304 responses are NOT free.** Verified against api.github.com: conditional requests that return 304 still decrement the anonymous quota (they are only refunded for authenticated requests). A no-change sync therefore costs 1 call anonymous, 0 with a token. The PRD A9 assumption was wrong for anonymous mode.
- **Comment ids.** Issue comments, review comments and reviews use separate GitHub id sequences that can overlap, so `comments` now has its own autoincrement `id` plus `github_id`, unique on `(project_id, type, github_id)` (migration `0001`).
- **Search vs core quota.** `search/issues` reports a separate quota in the same `x-ratelimit-*` headers; the tracker ignores any response whose `x-ratelimit-resource` is not `core`.
- **First review = earliest comment by a human who is not the PR author.** Bots are excluded because they comment within seconds and would make the metric meaningless (spec 05 may revisit).
- **Estimator** costs ~3 core calls plus 1-2 search calls. PR count and the scope start (date of the Nth newest PR) come from search; comment volumes come from `per_page=1` + the `Link: rel="last"` page count. Issue-comment counts are upper bounds (the endpoint includes non-PR issues).
- **Sync** sorts PRs by `updated` and stops at `last_synced_at`; comments are fetched `since` that time. `last_synced_at` is the job's start time so activity during a run is not missed.

**API surface added (consumed by spec 04):** `GET/POST /api/projects`, `GET/DELETE /api/projects/:id`, `POST /api/projects/:id/estimate`, `POST /api/projects/:id/import` (auto-selects import vs sync), `GET /api/github/quota`. Job status now includes `details.stages` and `details.quota` for the live progress panel.

**Live result (getsentry/sentry, max 300 PRs):** estimate 13 calls, actual 13 calls; 300 PRs (~4 days), 209 review comments, 225 issue comments, 0 duplicates; re-sync cost 1 call.

**Not yet verified live:** quota exhaustion and auto-resume run only against the fake server with a fake clock (exhausting the real 60/hour and waiting was not done).
