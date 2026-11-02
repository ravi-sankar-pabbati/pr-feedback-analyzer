# 04 UI shell: Settings, Projects, Import

**PRD:** D1, D2, D3, D4, D6, D15, D16(optional), A1, A3, A9-A11, A14; screens Projects, Project overview, Import, Settings; mockup 1
**Depends on:** 01, 02, 03

## Goal
The app frame and the first end-to-end workflow: add a repo, see the estimate, run the import with live progress, all in the browser.

## Tasks
1. **Layout:** app shell with nav (Projects, Settings; per-project sub-nav added by later specs), toast system, shared `ErrorState` / `EmptyState` / `Loading` components (D15).
2. **Settings page (D6):** GitHub token (optional, masked, shows "set / last 4"), LLM provider/model/key, bot patterns + allow-list, noise rules, budget cap, with inline validation and a "test connection" for GitHub token and LLM key.
3. **Projects page (D1):** add-repo form with inline validation (calls spec 03 validator), project cards/table showing repo, last sync, PR count, pipeline status; delete project (with confirm).
4. **Project overview / pipeline (D2):** stepper Import, Filter, Taxonomy, Classify, Cluster, Generate. Step status derived from `projects.pipeline_state` + latest job. Next step enabled only when prerequisites are met. Later steps render as disabled placeholders until their specs land.
5. **Import page:** URL (read-only after create), filters (date range, max PRs, base branch), "enrich" toggle, call estimate panel with remaining quota and reset time (A9, A10), Start button.
6. **Live job panel:** progress per stage, percent, ETA, log tail, Pause/Resume/Cancel, "resuming at HH:MM" message while waiting on the quota (D3, D15). "Sync now" button (A13).
7. API route handlers for projects CRUD, estimate, start-import, quota.
8. Responsive on a standard laptop width (D16 light/dark optional, skip).

## Acceptance criteria
- A new user can go from Settings to a finished import without documentation (acceptance #9, partial).
- Refreshing during a running import shows the correct state and progress (acceptance #10).
- Quota exhaustion shows a clear "resuming at ..." message and recovers on its own.
- Token is never present in any network response (check in test).

## Out of scope
Dashboard (spec 05), taxonomy (spec 07).

## Mockup notes ([01-import.png](../mockups/01-import.png))
- Top nav: logo, Projects, Dashboard, Explorer, Artifacts, settings gear on the right. Breadcrumb `Projects / owner/repo` under it, then the 6-step stepper (Import, Filter, Taxonomy, Classify, Cluster, Generate) with the active step highlighted.
- Before import: public repo URL, then three fields (Date range, e.g. "Last 12 months"; Max PRs; Base branch), an unchecked "Enrich with reviews and PR size (uses many more API calls)" checkbox, three stat tiles (Estimated API calls, Quota remaining "60 / 60", Estimated time), an amber warning when enrichment is ticked ("would add about N calls, roughly X hours"), buttons **Start import** and **Add GitHub token**.
- While running: card "Import in progress" with Pause / Cancel, overall progress bar, per-stage rows with status icons (done: "Pull requests: 212 fetched (3 pages)"; active: "Review comments: page 9 of 14"; queued: "Issue comments: queued"), and a quota line ("Quota: 41 of 60 requests left. Resets at 14:32. The job pauses and resumes on its own if it runs out.").
- "Add GitHub token" opens the token entry inline or navigates to Settings and returns.

---

## Implementation notes (built)

**Status:** done. Verified in a real browser (Edge driven by `playwright-core`, screenshots reviewed) plus 62 unit tests.

**What exists**
- App shell with the mockup's top nav (Projects / Dashboard / Explorer / Artifacts / settings gear), toasts, and shared `Loading` / `ErrorState` / `EmptyState` views. Dashboard, Explorer and Artifacts are "coming soon" placeholders pointing at their specs.
- `/projects`: add-repo form with inline validation (URL shape, repo exists/public), project cards with PR/comment counts, last sync and import status.
- `/projects/[id]`: pipeline overview with the 6-step stepper; step status is **derived** from data (`src/server/pipeline.ts`), never stored. Later steps show "Coming soon" once Import is done, "Locked" before.
- `/projects/[id]/import`: scope form (date range, max PRs, base branch, enrich), estimate tiles, enrichment warning, **Start import**, **Add GitHub token** (verifies via `/rate_limit` before saving), **Sync now**, live progress panel (per-stage rows, quota line, Pause/Resume/Cancel/Retry, activity log, "resuming at HH:MM" notice).
- `/settings`: GitHub token (verify, test, remove), Vertex AI config + credentials (path or encrypted upload), bot patterns + allow-list, custom noise rules (regex-validated), budget cap.

**Decisions**
- shadcn's CLI could not reach its registry (corporate TLS interception), and certificate checks were not disabled. Components are hand-written in shadcn style (`src/components/ui/`) on the same libraries (Radix, cva, tailwind-merge, lucide).
- Estimating costs ~3 core requests + 2 search requests, so it runs once on arrival and on demand ("Update estimate"), never per keystroke. Start import is disabled while the estimate is stale.
- "Start import" always sends `mode: "import"` (idempotent, can widen scope); "Sync now" sends `mode: "sync"`.
- A cancelled partial import leaves the Import step "ready" (not "done") so later steps don't unlock on incomplete data.
- The LLM "Test connection" button is present but disabled until spec 07.

**Bugs found by the browser run and fixed:** project cards showed the wrong PR/comment counts (subquery columns were unqualified, so `projects.id` resolved to the inner table's `id`; now covered by a regression test), a no-change sync left the PR row spinning, and the quota line on a finished job looked current (now labelled "when it finished").

**Live result (n8n-io/n8n, 300 PRs, anonymous):** estimate 34 calls / ~29 min including the wait; the job used 25 calls, hit the real quota limit, paused with "Waiting for GitHub quota ... resuming automatically at <reset time>", and resumed on its own.
