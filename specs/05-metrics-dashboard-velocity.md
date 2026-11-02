# 05 Metrics, Dashboard, Velocity

**PRD:** B5 (counts, human vs AI, trend), B7, B8, D8, D12, D15; mockup 3
**Depends on:** 03, 04 (works without LLM data: category widgets show empty state until spec 08)

## Goal
SQL-based reporting layer plus the Dashboard and Velocity screens. Delivers Milestone A.

## Tasks
1. **Metrics module** (`lib/metrics/`): pure SQL query functions taking a filter object `{projectId, from, to, author, path, category, excludeBotPrs}`. Functions:
   - `commentCounts` (total, human vs bot, by day/week for trend)
   - `aiShare` (overall and per category)
   - `timeToClose` (merge vs close-without-merge separately; median, p90, mean)
   - `timeToFirstReview` (approx from earliest non-author comment; flag `approximate`)
   - `reviewRounds` (only when enriched; otherwise `unavailable`)
   - `sizeSegmentation` (buckets by additions+deletions; only when enriched)
   - `prTable` (sortable, paginated)
2. Every metric returns `{value, quality: 'exact' | 'approximate' | 'unavailable', reason}` so the UI can label it (B8).
3. Bot-authored PRs excluded from velocity by default with a toggle (assumption 5). Per-author breakdowns are opt-in (assumption 6).
4. **Dashboard** (D8): summary tiles, category bar chart split human vs AI (empty until classification), human vs AI share, trend line, top repeated mistakes widget (empty until spec 10), velocity summary; filter bar (date range, author, path, category) persisted in URL query.
5. **Velocity page** (D12): time to first review, time to close, review rounds charts, segmented by PR size when available; sortable TanStack PR table with link to GitHub.
6. Charts with Recharts; "approx." / "unavailable in anonymous mode" labels with tooltip explaining why and how to unlock (enrich / token).
7. Performance: add indexes as needed; dashboards load < 2s for a 500-PR dataset (seed script generating a synthetic 500-PR DB for benchmarking).
8. Unit tests for each query against a small seeded fixture DB, including edge cases (unmerged PRs, PR with no comments, null timestamps).

## Mockup notes ([03-dashboard.png](../mockups/03-dashboard.png))
- Filter row of four dropdowns: date range (default "Last 12 months"), authors, categories, paths.
- Four tiles: Comments analyzed, AI-authored % , Median time to close, First response with an amber **approx.** badge.
- "Feedback by category": horizontal stacked bars, blue = Human, orange = AI or bot, sorted by total descending, with a legend.
- "Top repeated mistakes": rows with cluster title, category, "N comments - M PRs", chevron to the cluster detail.

## Acceptance criteria
- After an anonymous import, the Dashboard and Velocity screens render with correct numbers (cross-checked by hand against a few PRs).
- Approximate/unavailable metrics are visibly labeled.
- Filters change results and survive refresh via URL.
- Load time target met on the synthetic dataset.

## Out of scope
Category data (needs spec 08).

---

## Implementation notes (built)

**Status:** done. 24 metrics tests (hand-computed fixture) + a 500-PR performance test; verified in a real browser against the imported getsentry/sentry data (300 PRs, 434 comments). API numbers were cross-checked against independent raw SQL (434 comments / 256 bot; 114 merged PRs, median 1.5569 h; 12 closed unmerged; 101 open) and matched exactly.

**Code:** `src/server/metrics/` (`filters.ts`, `stats.ts`, `queries.ts`); API `GET /api/projects/:id/{dashboard,velocity,prs,filters}`; UI `/projects/:id/dashboard` and `/projects/:id/velocity` (new "Velocity" nav item), shared `useMetricFilters` hook (state lives in the URL), Recharts charts, TanStack Table v8 (v9 is a different API; pinned to 8).

**Decisions**
- Every metric is `{ value, quality: exact | approximate | unavailable, reason }`. First-response time is `approximate` until the project is enriched; review rounds and size segments are `unavailable` until enrichment, with a hover/inline reason and a link to the Import page.
- Filters: the **author** filter means *comment author* on the Dashboard feedback widgets and *PR author* on Velocity. The Dashboard's velocity tiles deliberately ignore it (a comment author is not a PR author); a regression test covers this. **Path** and **category** apply to comments only.
- Per-author reporting stays opt-in: charts list bot accounts but never rank individual humans; the author dropdown is a filter, not a leaderboard.
- Bot-authored PRs (e.g. Dependabot) are excluded from velocity unless "Include bot-authored PRs" is ticked.
- Empty review wrappers (enrichment `review` rows with no body) and comments the filter step marks non-substantive are not counted as feedback. A manual label overrides the LLM category everywhere.
- "Review rounds" = review submissions by humans other than the PR author (an empty COMMENTED wrapper counts as a submission).
- Added widgets beyond the spec so the Dashboard is useful before classification exists: comments over time, most active AI reviewers, feedback by code area. Category and repeated-mistake widgets show an explanatory empty state until specs 08/10.

**Bugs found while building and fixed:** a `GROUP BY category` alias collided with the joined tables' `category` columns (SQLite "ambiguous column"; would have broken the category chart the moment classification existed); TanStack columns without accessors silently couldn't sort; the comment-author filter blanked the velocity tiles.

**Performance:** dashboard, velocity, PR table and filter-options endpoints each answer in ~30 ms on the Sentry data; the 500-PR / 5,000-comment synthetic test runs all dashboard queries, the PR table and the filter options in 45 ms (test asserts < 750 ms; the budget was 2 s). Added indexes `prs(project_id, created_at)` and `comments(project_id, author)` (migration 0002).

**Not covered:** the Dashboard has no category data until spec 08, so the category chart and category filter were only exercised by unit tests, not in the browser.
