# 13 Validation, polish, docs

**PRD:** D14, D10 (accuracy feed), D15, D16, Section 9 acceptance criteria, Section 12 deliverables
**Depends on:** all previous

## Goal
Measure the POC against its acceptance criteria, close UX gaps, and ship documentation.

## Tasks
1. **Validation view (D14):** draw a random sample of N (default 100) comments; user labels each blind to the LLM label; show agreement % overall and per category, confusion highlights, and export. Reuses `manual_labels` flow from spec 09 but keeps blind labeling separate from corrections (separate table or flag, so validation is unbiased).
2. **Skill rating:** simple per-skill rating ("usable / minor edits / unusable") by reviewer name, stored and summarized for acceptance #6.
3. **Acceptance checklist page or script:** records results for criteria 1-10 (can be a Markdown doc filled in by hand plus the validation numbers from the UI).
4. **Error/empty/loading audit** across all screens (D15); fix gaps. Standardize messages like "Anonymous rate limit reached; resuming at 14:32" and "Repository not found or is private".
5. **Playwright smoke test** for the primary flow with mocked GitHub + fake LLM: settings, add project, import, lock taxonomy, classify, cluster, generate, download.
6. **Performance pass:** dashboards < 2s on the 500-PR synthetic dataset; fix slow queries.
7. **Secret-leak audit:** grep responses and logs in tests for the token/key.
8. **Reference dataset:** run the full pipeline on the chosen public repo and keep the resulting SQLite DB and artifacts as the demo deliverable (Section 12.2-12.5).
9. **README:** prerequisites (Node 20+), `npm install`, `.env.local` / `APP_SECRET`, `npm run dev`, usage walkthrough, known limitations (anonymous mode approximations, undetectable AI reviewers, privacy of text sent to the LLM).
10. Optional: light/dark mode (D16), remaining unmocked screens polish (Projects, Explorer, Repeated mistakes, Velocity, Validation, Settings).

## Acceptance criteria
- All Section 9 criteria are measured and recorded, with pass/fail and notes.
- A first-time user completes repo-to-dashboard from the README alone (acceptance #9).
- Playwright smoke test passes in CI/local.
- Demo DB and generated artifacts are checked in or documented for reproduction.

---

## Implementation notes (built)

**Status:** done, except the measurements that need people (below). 23 new tests (319 total) plus the browser smoke test, which passes end to end.

**What was built**
- **Validation view (D14):** `server/validation/service.ts`, page `/projects/:id/validation`. Two blind checks: category accuracy (default 100 comments) and AI/bot precision (comments the system flagged as AI; default 50). Samples are seeded random per project, kind and batch (reproducible, different each draw). The labeller never receives the system's answer (a test asserts the payload has no category, summary, confidence or severity); the system's answer is snapshotted in `validation_samples.model_value` when the sample is drawn. Results: agreement, 95% Wilson interval, per-category agreement, top confusions, false-positive accounts for the bot check, CSV export. Skips are excluded from the denominator. Kept in its own table, so it is independent of `manual_labels`. Migration `0009`.
- **Skill ratings:** `skill_ratings` (one rating per reviewer per file). A file passes with 2+ reviewers and no "unusable"; the share is over all skill files so unrated files count against the 70% target.
- **Acceptance checklist:** `server/validation/acceptance.ts`, page `/projects/:id/acceptance`, Markdown export. Measures what it can (import done, duplicate check, agreement, bot precision, group count, ratings, pipeline time and spend against the cap) and records a person's verdict and note per criterion in settings. Criteria 1b, 5 (reviewer confirmation), 8, 9, 10 need a person; criterion 3 only passes on a full 100-comment sample.
- **Playwright smoke test:** `npm run test:e2e` (`scripts/e2e.ts`). Builds the app into `.next-e2e` (so a running dev server is undisturbed), starts a fake GitHub HTTP server (`GITHUB_API_URL`, 24 PRs with three repeated themes) and the app with a deterministic fake model (`PRFA_FAKE_LLM=1`, `server/llm/fake.ts`; only active when that variable is set), then drives Edge/Chrome through settings, add repository, import, filter, taxonomy discover and lock, classify, cluster, generate, dashboard, explorer, artifacts and the ZIP download. Fails on any step timeout or browser error. About 4-5 minutes.
- **Secret-leak audit:** `server/__tests__/secret-leak.test.ts` stores a GitHub token and a Vertex key, then checks the public settings, the settings table, job logs and views, the project overview and a validation error for any plaintext.
- **Performance:** the 500-PR / 5,000-comment dashboard test asserts all dashboard queries finish in under 750 ms (typically a few tens of ms). Its fixture timeout was raised because inserts are slower with the search index.
- **Reference dataset:** `reference/n8n-io-n8n/` (the 12 skills, checklist, report and CSV tables) with `reference/README.md` (provenance, cost, caveats, how to reproduce); `scripts/export-reference.ts` writes it from any project. The SQLite file is not committed (third-party comments, encrypted secrets) and is documented as reproducible.
- **README:** rewritten (prerequisites, install, `.env.local`, Vertex setup, a repository-to-dashboard walkthrough, commands, privacy, limitations, troubleshooting).
- **Audit findings fixed:** the Dashboard said "No data yet / Go to Import" when data existed but fell outside the default last-12-months window; it now says "Nothing in this date range" with a "Show all time" button (found by the smoke test). Every page was opened for a full project, an empty project and a missing project: no console errors, no 500s, no stuck loading, sensible empty states. Standard messages already existed ("Repository not found or is private", anonymous rate limit with the reset time).

**Not done (needs people or is optional)**
- **Acceptance numbers for #3, #4, #6** (agreement, bot precision, skill ratings) and #1b, #5, #8, #9, #10 are recorded as "not decided" until someone does them; the app now measures them but nobody has labelled a sample yet. #7: the 500-PR run was not done (the reference run is 300 PRs; cost $2.76 including experiments, well under the $5 cap).
- Light/dark mode (optional D16) was not built.
- Taxonomy sample views still show bot "Addressed in" lines (they use the older comment cleaner).
