# Implementation Plan: PR Feedback Analyzer (POC)

Source: [PRD_PR_Feedback_Analyzer.md](../PRD_PR_Feedback_Analyzer.md) (v0.5). Each spec below is a self-contained unit of work with PRD references, tasks, and acceptance criteria.

## Spec index and build order

| # | Spec | PRD phase | Depends on | Est. |
|---|---|---|---|---|
| 01 | [Foundation: project, DB, settings, secrets](01-foundation.md) | 1 | none | 1-1.5d |
| 02 | [Job system: worker, queue, SSE](02-job-system.md) | 1 | 01 | 1d |
| 03 | [GitHub extraction (anonymous + token)](03-github-extraction.md) | 1 | 01, 02 | 2d |
| 04 | [UI shell: Settings, Projects, Import](04-ui-shell-import.md) | 2 | 01-03 | 2-3d |
| 05 | [Metrics, Dashboard, Velocity](05-metrics-dashboard-velocity.md) | 3 | 03, 04 | 3d |
| 06 | [Noise filter and bot detection](06-noise-and-bot-detection.md) | 4 | 03 | 1d |
| 07 | [LLM layer, taxonomy discovery and editor](07-llm-and-taxonomy.md) | 4 | 02, 04, 06 | 2d |
| 08 | [Classification and cost control](08-classification.md) | 4 | 07 | 2d |
| 09 | [Comment explorer and manual correction](09-comment-explorer.md) | 5 | 08 | 1.5d |
| 10 | [Clustering and repeated-mistakes view](10-clustering.md) | 5 | 08 | 2d |
| 11 | [Artifact generation](11-artifact-generation.md) | 6 | 08, 10 | 2d |
| 12 | [Artifacts view and downloads](12-artifacts-ui.md) | 6 | 11 | 1.5d |
| 13 | [Validation, polish, docs](13-validation-polish.md) | 7 | all | 2-3d |

**Milestone A (demo-able, specs 01-05):** import a repo from the UI, see comment counts and velocity. No LLM needed.
**Milestone B (specs 06-10):** taxonomy, classification, dashboard by category, repeated mistakes.
**Milestone C (specs 11-13):** skill files, checklist, report, validation, docs.

Parallelism: after 03, spec 05 (SQL metrics) and spec 06 can proceed in parallel. After 08, specs 09 and 10 are independent.

## Assumptions (answers to PRD open questions; change here if wrong)

1. **Reference repo: `n8n-io/n8n`** (decided). Chosen over getsentry/sentry for denser review discussion (~6 inline review comments per PR vs ~1.7 over the same window) and confirmed multi-bot reviews on its PRs (e.g. PR #40296). Import scope for anonymous mode: ~200-300 most recent PRs (~30-35 API calls). `getsentry/sentry` stays as a second, bot-heavy test project.
   - **Mockups:** four screenshots exist in [../mockups/](../mockups/) (Import, Taxonomy editor, Dashboard, Artifacts). Specs 04, 05, 07, 12 reference them for layout. Other screens are unmocked and follow the same visual style (top nav: Projects, Dashboard, Explorer, Artifacts, settings gear; light cards; blue = human, orange = AI/bot).
2. **LLM provider: Gemini on Google Vertex AI** (decided), authenticated with the service-account JSON `rfp-ai-91738-fabaa396b13a.json` (GCP project `rfp-ai-91738`). One provider covers chat/JSON generation and embeddings (clustering), so open question 11 is resolved. Still behind a small `LlmProvider` interface. Models are configurable in Settings: a Flash-class model for bulk classification, a Pro-class model for taxonomy/generation, a Vertex embedding model for clustering. Exact model IDs and region must be verified against what the project has enabled (see spec 07).
   - **Credential handling:** the JSON holds a private key. It must never be committed, logged, or sent to the browser. Plan: move it out of the repo root (e.g. `secrets/`, git-ignored, or outside the workspace), reference it by path via Settings/`GOOGLE_APPLICATION_CREDENTIALS`, or accept an upload that is stored encrypted (spec 01).
3. **Taxonomy:** seeded with PRD section 8 list as hints to the discovery prompt, but discovered from data and user-editable.
4. **Skill format:** Claude `SKILL.md` (PRD C1) only. Cursor/Copilot export is post-POC.
5. **Time to close:** all PRs, including closed-without-merge, shown separately from merged; weekends not excluded. Bot-authored PRs (e.g. Dependabot) excluded from velocity by default, with a toggle.
6. **Per-author analysis:** team-level by default; per-author views behind an opt-in toggle.
7. **Deployment:** single user, local laptop, no auth.
8. **UI library:** Tailwind + shadcn/ui, Recharts, TanStack Table.
9. **Token:** optional; the app must be fully usable without one.

## Cross-cutting conventions

- TypeScript strict; Zod for all external input (API bodies, LLM output, GitHub payloads).
- Drizzle + better-sqlite3; migrations checked in; every domain table has `project_id`.
- All long work goes through the job system (spec 02); no long work in request handlers.
- Secrets never leave the server (PRD NFR); log redaction from day one.
- Every screen implements loading, empty, and error states (D15).
- Every analysis row stores `model`, `prompt_version`, `analyzed_at`.
- Tests: Vitest for logic (rate-limit math, noise filter, bot detection, metrics SQL, clustering); Playwright smoke test for the primary flow in spec 13. GitHub and LLM calls are mocked with recorded fixtures in tests.

## Risks to watch while building

- Anonymous 60 req/hr: the extraction spec's call-estimate and resume logic is the riskiest piece; build it first and test with a fake clock.
- Worker/web process sharing one SQLite file: enable WAL mode and short transactions (spec 01).
- Clustering quality in TypeScript: time-box; fall back to LLM-assisted grouping (spec 10).
