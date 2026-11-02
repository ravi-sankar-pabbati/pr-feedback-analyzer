# PRD: PR Feedback Analyzer (POC)

| | |
|---|---|
| **Status** | Draft v0.5 (UI-first; Next.js/TypeScript; no CLI, no Docker; public repos, no GitHub token required; UI mockups added) |
| **Type** | Proof of Concept |
| **Owner** | TBD |
| **Last updated** | 2026-10-05 |

---

## 1. Overview

PR Feedback Analyzer is a web application (every workflow is driven from the UI; there is no CLI) that ingests the pull request history of a GitHub repository, stores every PR and its review feedback in SQLite, and uses LLM-assisted analysis to surface **what reviewers keep telling developers**. From that analysis it generates two artifacts: AI-consumable **code review skill files** (one per feedback category) and a **human code review checklist**, plus PR velocity metrics.

**One-line pitch:** Turn a repo's past review comments into an evidence-based review playbook for both humans and AI reviewers.

## 2. Problem Statement

- Teams repeat the same mistakes across PRs (missing error handling, weak tests, naming issues), and the knowledge of "what we always flag" lives in reviewers' heads and scattered comments.
- There is no easy way to quantify what kinds of feedback dominate, how much is already being given by AI tools, or how review friction affects delivery speed.
- AI code reviewers are typically configured with generic rules, not rules derived from the team's actual review history.
- Review checklists are usually written from opinion rather than data, which makes them hard to prioritize and hard to get adoption for.

## 3. Goals and Non-Goals

### Goals
1. Extract PR and comment data for any **public** GitHub repo into a local SQLite database, with **no GitHub account or token required** for the POC. A GitHub token is an optional upgrade that unlocks fuller data and higher rate limits.
2. Categorize review feedback into a stable taxonomy and report counts per category.
3. Identify repeated mistakes (patterns recurring across PRs, files, and authors).
4. Quantify how many comments were authored by AI/bot reviewers vs. humans.
5. Generate a skill file per category that an AI agent can use to perform code review.
6. Generate a human code review checklist ranked by observed frequency.
7. Report PR velocity metrics, including time to close.

### Non-Goals (for the POC)
- Real-time or webhook-driven ingestion (batch only).
- A command-line interface (all workflows are UI-only).
- Multi-user accounts, roles, or SSO (POC runs as a single-user, locally hosted app).
- Support for GitLab, Bitbucket, or Azure DevOps.
- Private repositories (these require a token; supported only through the optional token mode).
- Multi-repo or org-wide aggregation.
- Automatically posting comments to live PRs.
- Individual developer performance scoring (see Risks).

## 4. Users and Use Cases

| Persona | Need | Primary output |
|---|---|---|
| **Engineering manager / tech lead** | Understand where review effort goes and what slows PRs down | Category counts, velocity report |
| **Developer** | Avoid known review pitfalls before opening a PR | Human checklist |
| **Platform / DevEx engineer** | Tune AI code reviewers to the team's real standards | Skill files |
| **Reviewer** | Stop repeating the same comments | Repeated-mistake report, checklist |

## 5. Scope and Functional Requirements

### 5.1 Module A: PR Data Extraction

| ID | Requirement | Priority |
|---|---|---|
| A1 | Accept a public GitHub repo URL (`https://github.com/{owner}/{repo}`) via a UI form, validate it inline (exists, is public), and parse owner/repo | Must |
| A2 | **Anonymous mode (default):** work with no credentials against public repos using the GitHub REST API | Must |
| A3 | **Token mode (optional):** a GitHub token can be added in Settings (stored server-side, masked, never returned to the browser). When present, the app uses it for a much higher rate limit (5,000 requests/hour) and unlocks full-fidelity data (see A12) | Should |
| A4 | Fetch all PRs (open, closed, merged) with pagination (100 per page) | Must |
| A5 | Fetch comments using **repo-level REST endpoints** to minimize calls: all review comments (`/pulls/comments`) and all issue comments (`/issues/comments`, filtered to PRs), instead of per-PR calls | Must |
| A6 | Capture metadata per comment: author, author type (User/Bot), created/updated date, body, file path, line, diff hunk, reply-to ID | Must |
| A7 | Capture PR metadata available from the list endpoint: title, author, state, created/merged/closed timestamps, base branch, labels | Must |
| A8 | Persist everything to SQLite with idempotent upserts so re-runs do not duplicate data | Must |
| A9 | **Rate-limit awareness:** anonymous access is limited to 60 requests/hour per IP. The app reads the current limit from the `/rate_limit` endpoint (does not consume quota), tracks remaining requests, uses conditional requests (ETags) on re-syncs, and shows remaining quota and reset time in the UI | Must |
| A10 | **Pre-import call estimate:** before importing, show the estimated number of API calls and time required (including waiting for hourly resets), and let the user adjust scope (date range, max PRs) to fit | Must |
| A11 | **Resumable imports:** if the quota is exhausted, the job pauses until the reset time and resumes automatically; progress is persisted so nothing is refetched | Must |
| A12 | **Full-fidelity enrichment (optional, quota permitting or token mode):** per-PR calls to fetch reviews (approve / changes requested / comment), PR size (additions, deletions, changed files), and, with a token, review thread resolved status via GraphQL | Should |
| A13 | Support incremental sync (only PRs updated since last run) via a "Sync now" button | Should |
| A14 | Support optional filters in the import form: date range, max PR count, base branch | Should |

**Data completeness by mode**

| Data | Anonymous mode | Token mode |
|---|---|---|
| PR list and metadata (title, author, state, dates, labels) | Yes | Yes |
| Inline review comments with diff hunks | Yes (repo-level endpoint) | Yes |
| Issue (conversation) comments | Yes (repo-level endpoint) | Yes |
| Reviews (approve / changes requested) | Only via per-PR calls (limited by quota) | Yes |
| PR size (additions, deletions, files changed) | Only via per-PR calls (limited by quota) | Yes |
| Review thread resolved status | No | Yes (GraphQL) |
| Rate limit | 60 requests/hour per IP | 5,000 requests/hour |

Anonymous-mode approximations: *time to first review* is derived from the earliest non-author comment on the PR, and *review rounds* are not reported unless reviews are enriched. The UI labels any metric that is approximate or unavailable in the current mode.

### 5.2 Module B: Feedback Analysis

| ID | Requirement | Priority |
|---|---|---|
| B1 | **Noise filtering:** exclude non-substantive comments (LGTM, thanks, emoji-only, bot boilerplate, merge notices) before categorization | Must |
| B2 | **Bot/AI detection:** flag comments from bots using `author_type = Bot`, login patterns (e.g., `[bot]`, `copilot`, `coderabbit`, `sonar`), and a configurable allow-list | Must |
| B3 | **Taxonomy discovery:** run an LLM pass over a sample of comments to propose categories; the user reviews, edits (rename, merge, split, delete, add), and locks a taxonomy of ~8-12 categories in a taxonomy editor screen | Must |
| B4 | **Classification:** assign each substantive comment exactly one primary category (optional secondary), severity, and an actionable flag using structured JSON output | Must |
| B5 | **Category counts:** total, human vs. AI split, and trend over time per category | Must |
| B6 | **Repeated mistakes:** cluster similar comments within each category (embeddings or LLM grouping) and report clusters appearing in N or more PRs, with breakdown by file path/module and author | Must |
| B7 | **AI comment share:** number and percentage of review comments authored by AI/bots, overall and per category | Must |
| B8 | **PR velocity:** time to merge/close (always available); time to first review (approximated from earliest non-author comment in anonymous mode); review rounds and PR-size segmentation (when enriched data is available). The UI clearly labels approximate or unavailable metrics | Must |
| B9 | Cache LLM results so re-runs only classify new comments | Should |
| B10 | Report classification confidence and allow spot-check export (CSV) for manual validation | Should |

### 5.3 Module C: Output Generation

| ID | Requirement | Priority |
|---|---|---|
| C1 | **Skill files:** for each category, generate a `SKILL.md` containing: purpose, when to apply, what to look for, example violations (drawn from real comments and diff hunks, anonymized), what good looks like, and suggested comment wording | Must |
| C2 | Skill files must be grounded in real top-N examples per category rather than generic advice | Must |
| C3 | **Human checklist:** Markdown checklist ranked by frequency, each item showing category, plain-language check, and evidence (e.g., "flagged 38 times across 14 PRs") | Must |
| C4 | **Summary report:** Markdown report with category counts, human vs. AI split, top repeated mistakes, and velocity metrics | Must |
| C5 | Skill files follow a consistent template and validate against a simple schema | Should |
| C6 | Export of all report tables as CSV | Could |
| C7 | Skill files, checklist, and report are previewed in the UI and downloadable (individually or as a single ZIP) | Must |

### 5.4 Module D: Web UI (all workflows)

Every workflow in Modules A-C must be executable end to end from the UI, with no terminal use required.

| ID | Requirement | Priority |
|---|---|---|
| D1 | **Projects:** user can add multiple repos as projects; a project list shows repo, last sync, PR count, and pipeline status | Must |
| D2 | **Guided pipeline:** a step-based workflow (Import, Filter, Taxonomy, Classify, Cluster, Generate) shows the status of each step and enables the next step only when prerequisites are met | Must |
| D3 | **Long-running jobs:** extraction, classification, clustering, and generation run as background jobs with live progress (counts, percent, ETA), logs, and Pause/Resume/Cancel controls | Must |
| D4 | Jobs survive a page refresh or browser close; the user can return and see current status | Must |
| D5 | **Cost estimate:** before classification or generation, show estimated LLM calls and cost; require confirmation and enforce a configurable budget cap | Must |
| D6 | **Settings:** optional GitHub token, LLM provider/model/API key, bot-detection patterns, budget cap, and noise-filter rules, all editable in the UI | Must |
| D7 | **Taxonomy editor:** view proposed categories with sample comments; edit, merge, split, add, and lock | Must |
| D8 | **Dashboard:** category counts (bar chart), human vs. AI share, trend over time, top repeated mistakes, and velocity metrics, with filters for date range, author, path, and category | Must |
| D9 | **Comment explorer:** searchable, filterable table of comments showing metadata, diff hunk, assigned category, confidence, and a link to the comment on GitHub | Must |
| D10 | **Manual correction:** user can reassign a comment's category; corrections are stored, override LLM labels, and feed the validation-accuracy view | Should |
| D11 | **Repeated-mistake view:** list of clusters with representative comments, occurrence count, affected PRs/files, and drill-down to examples | Must |
| D12 | **Velocity view:** charts for time to first review, time to close, and review rounds, segmented by PR size, with a sortable PR table | Must |
| D13 | **Artifacts view:** browse generated skill files and the checklist, edit them in a Markdown editor with live preview, regenerate per category, and download | Must |
| D14 | **Validation view:** sample N comments, let the user label them, and show agreement percentage against LLM labels | Should |
| D15 | Clear empty, loading, and error states on every screen, with actionable error messages (e.g., "Anonymous rate limit reached; resuming at 14:32" or "Repository not found or is private") | Must |
| D16 | Responsive layout usable on a standard laptop screen; light/dark mode is optional | Could |

## 6. Data Model (SQLite)

```sql
CREATE TABLE prs (
  id INTEGER PRIMARY KEY,           -- GitHub PR id
  number INTEGER NOT NULL,
  title TEXT,
  author TEXT,
  state TEXT,                       -- open | closed | merged
  created_at TEXT,
  merged_at TEXT,
  closed_at TEXT,
  first_review_at TEXT,             -- approximated from earliest non-author comment unless reviews are enriched
  additions INTEGER,                -- NULL until enriched
  deletions INTEGER,                -- NULL until enriched
  changed_files INTEGER,            -- NULL until enriched
  base_branch TEXT,
  labels TEXT                       -- JSON array
);

CREATE TABLE comments (
  id INTEGER PRIMARY KEY,           -- GitHub comment id
  pr_id INTEGER NOT NULL REFERENCES prs(id),
  type TEXT NOT NULL,               -- issue | review_comment | review (review only when enriched)
  author TEXT,
  author_type TEXT,                 -- User | Bot
  body TEXT,
  created_at TEXT,
  updated_at TEXT,
  path TEXT,
  line INTEGER,
  diff_hunk TEXT,
  in_reply_to_id INTEGER,
  review_state TEXT,                -- APPROVED | CHANGES_REQUESTED | COMMENTED
  is_resolved INTEGER
);

CREATE TABLE comment_analysis (
  comment_id INTEGER PRIMARY KEY REFERENCES comments(id),
  is_substantive INTEGER,
  category TEXT,
  secondary_category TEXT,
  severity TEXT,                    -- low | medium | high
  is_actionable INTEGER,
  is_ai_generated INTEGER,
  cluster_id INTEGER,
  summary TEXT,
  confidence REAL,
  model TEXT,
  analyzed_at TEXT
);

CREATE TABLE sync_state (
  repo TEXT PRIMARY KEY,
  last_synced_at TEXT
);

CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  repo_url TEXT UNIQUE NOT NULL,
  owner TEXT,
  name TEXT,
  created_at TEXT,
  auth_mode TEXT,                   -- anonymous | token
  is_enriched INTEGER DEFAULT 0,    -- reviews and PR size fetched
  pipeline_state TEXT               -- JSON: status per step
);

CREATE TABLE taxonomy (
  id INTEGER PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id),
  name TEXT NOT NULL,
  description TEXT,
  is_locked INTEGER DEFAULT 0
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id),
  type TEXT,                        -- extract | classify | cluster | generate
  status TEXT,                      -- queued | running | paused | failed | done | cancelled
  progress_current INTEGER,
  progress_total INTEGER,
  error TEXT,
  started_at TEXT,
  finished_at TEXT
);

CREATE TABLE manual_labels (
  comment_id INTEGER PRIMARY KEY REFERENCES comments(id),
  category TEXT,
  labeled_at TEXT
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,             -- secrets stored encrypted
  value TEXT
);
```

Note: the PR/comment/analysis tables above also gain a `project_id` column so multiple repos can coexist in one database.

## 7. Technical Approach

**Stack (suggested): a single Next.js (TypeScript) codebase, no Python, no Docker.**
- **App framework:** Next.js (App Router) with TypeScript for UI, API route handlers, and server logic. Run as a normal Node.js server (`next dev` / `next build && next start`), not on a serverless host, so it can keep a local SQLite file and run long jobs.
- **GitHub access:** Octokit REST (`@octokit/rest` with the throttling and retry plugins) for pagination, rate-limit handling, and conditional requests. Works unauthenticated for public repos (60 requests/hour per IP). When an optional token is provided, `@octokit/graphql` can be used for review threads and richer per-PR data. Note: GitHub's GraphQL API requires authentication, so anonymous mode is REST-only.
- **Database:** SQLite via `better-sqlite3` with Drizzle ORM (or Prisma) for schema and migrations.
- **Background jobs:** a separate Node worker process started alongside the web server (e.g., `npm run dev` launches both via `concurrently`), polling the persisted `jobs` table. A lightweight queue library (e.g., `better-queue` or a simple custom SQLite-backed queue) is sufficient; no Redis required.
- **Realtime progress:** Server-Sent Events from a route handler that streams job status from the `jobs` table.
- **UI:** React with Tailwind and shadcn/ui, Recharts for charts, TanStack Table for data tables, and a Markdown editor with preview for the Artifacts screen.
- **AI:** official LLM provider TypeScript SDK with structured JSON output (validated with Zod) for classification and generation; an embeddings API for clustering.
- **Clustering:** cosine-similarity grouping (threshold or agglomerative) over embeddings within each category, implemented in TypeScript; alternatively, LLM-assisted grouping. A Python service is out of scope for the POC.
- **Secrets:** stored in the `settings` table, encrypted with a key derived from a local environment variable or `.env.local`.
- **Setup:** prerequisites are Node.js 20+ and npm only. Install and run with `npm install` then `npm run dev` (or `npm run build && npm start`).

**Architecture:**

```
Browser (Next.js UI)
   |  REST + SSE
   v
Next.js server (route handlers) ---> Worker process (extract / classify / cluster / generate)
   |                                       |
   v                                       v
SQLite file (local)  <------------  GitHub API, LLM API
```

**Pipeline (each step is triggered and monitored from the UI):**

```
GitHub URL (UI form)
   |
   v
[1] Extract  --> SQLite (prs, comments)
   |
   v
[2] Filter noise + detect bots
   |
   v
[3] Discover taxonomy (sample) --> user edits and locks categories in UI
   |
   v
[4] Classify all comments (batched, cached)
   |
   v
[5] Cluster repeated mistakes + compute metrics (SQL)
   |
   v
[6] Generate: skill files, checklist, summary report
```

**Key design decisions**
- **REST repo-level endpoints in anonymous mode** (all review comments and all issue comments in a few paginated calls) to fit within 60 requests/hour; GraphQL only when a token is available.
- **Estimate before import, and make imports resumable** so the hourly quota is a visible, managed constraint rather than a failure.
- **Enrichment is optional and incremental** (reviews, PR size) so the core analysis works from the cheapest data.
- **Taxonomy is locked before bulk classification** so counts are comparable and stable across runs.
- **Cheaper model for bulk classification**, stronger model for taxonomy discovery and skill/checklist generation.
- **Diff hunk is passed to the LLM** with each comment, since many review comments are meaningless without code context.
- **Metrics via plain SQL** wherever possible; the LLM is used only for what requires language understanding.
- **Jobs are first-class and persisted** (a `jobs` table) so the UI can show progress, survive refreshes, and resume after failure.
- **Secrets stay server-side:** the browser never receives the optional GitHub token or the LLM key after they are saved.

## 8. Proposed Taxonomy (starting point, to be validated)

| Category | Example feedback |
|---|---|
| Error handling | Missing try/catch, swallowed exceptions, no null check |
| Testing | Missing tests, weak assertions, flaky tests |
| Naming and readability | Unclear names, overly complex functions |
| Architecture and design | Wrong layer, tight coupling, duplication |
| Performance | N+1 queries, unnecessary loops, large payloads |
| Security | Input validation, secrets, authz gaps |
| Documentation | Missing comments, outdated README/docstrings |
| Style and formatting | Lint issues, formatting, import order |
| Correctness / logic bugs | Off-by-one, wrong condition, race conditions |
| Config and dependencies | Version pins, env handling, unused deps |

## 9. Success Metrics

**POC acceptance criteria**

| # | Criterion | Target |
|---|---|---|
| 1 | Anonymous mode: extraction of PRs, review comments, and issue comments completes without manual intervention for a public repo with ~300 PRs, pausing and resuming automatically if quota runs out | Pass |
| 1b | Token mode (if a token becomes available): extraction completes for a repo with 500+ PRs including reviews and PR size | Pass |
| 2 | Re-running extraction creates zero duplicate rows | Pass |
| 3 | Classification agreement with a human-labeled sample of 100 comments | >= 80% |
| 4 | Bot/AI detection precision on a manual sample | >= 95% |
| 5 | At least 5 repeated-mistake clusters identified, each validated as real by a reviewer | Pass |
| 6 | Generated skill files rated "usable with minor edits" by 2+ reviewers | >= 70% of files |
| 7 | End-to-end run (extract to reports) on a 500-PR repo | < 2 hours, < defined LLM cost cap |
| 8 | Every workflow (import, taxonomy, classify, cluster, generate, download) completed entirely from the UI | Pass |
| 9 | A new user completes repo-to-dashboard without documentation | Pass |
| 10 | A browser refresh during a running job loses no progress and the UI shows the correct status | Pass |

**Product signals to watch after POC**
- Reviewers' stated willingness to adopt the checklist.
- Reduction in recurring comment categories after the checklist or skill files are introduced (follow-up study).

## 10. Non-Functional Requirements

- **Cost control:** configurable LLM budget cap and dry-run mode that estimates cost before processing.
- **Privacy:** data stays local (SQLite file); only comment text and diff hunks sent to the LLM provider. Provide a redaction hook for secrets/PII.
- **Reproducibility:** store model name, prompt version, and timestamp with every analysis row.
- **Resilience:** resumable runs; failures on individual PRs or comments are logged and skipped, not fatal.
- **Portability:** runs on any machine with Node.js 20+ via `npm install` and `npm run dev`; no Docker, no Python, no Redis, and no external services besides GitHub and the LLM API.
- **Secrets handling:** the optional GitHub token and the LLM key are encrypted at rest, masked in the UI, and excluded from logs and API responses.
- **UI responsiveness:** dashboards load in under 2 seconds for a 500-PR dataset; long operations never block the UI.
- **Usability:** a first-time user can go from entering a repo URL to viewing the dashboard without documentation.

## 11. UI Screens and Primary Flow

### Screen map

| Screen | Purpose | Key elements |
|---|---|---|
| **Projects** | Entry point; manage repos | Add-repo form, project cards with status and last sync |
| **Project overview / pipeline** | Run the workflow step by step | Stepper (Import, Filter, Taxonomy, Classify, Cluster, Generate), job status, Run/Pause/Cancel buttons, cost estimate dialog |
| **Import** | Pull PR data | Public repo URL, date range, max PRs, base branch, API call estimate, live progress, remaining quota and reset time, optional "enrich" toggle |
| **Taxonomy editor** | Define and lock categories | Proposed categories, sample comments, merge/split/rename/add, Lock button |
| **Dashboard** | Headline insights | Category counts, human vs. AI share, trends, top repeated mistakes, velocity summary, filters |
| **Comment explorer** | Inspect and correct data | Search, filters, diff hunk viewer, category override, GitHub link |
| **Repeated mistakes** | See recurring issues | Cluster list, occurrence counts, affected files/PRs, examples |
| **Velocity** | PR speed analysis | Time-to-first-review, time-to-close, review rounds, by-size segmentation, PR table |
| **Artifacts** | Skill files, checklist, report | Markdown editor with preview, regenerate, download (single file or ZIP) |
| **Validation** | Measure accuracy | Random sample labeling, agreement percentage |
| **Settings** | Configuration | Optional GitHub token, LLM provider/key/model, bot patterns, noise rules, budget cap |

### Primary user flow

1. **Settings:** enter the LLM key (one-time). A GitHub token is optional and can be skipped.
2. **Projects:** paste a public repo URL and click Import.
3. **Import:** review the API call estimate, adjust scope if needed, and watch progress; if the anonymous quota runs out the job pauses and resumes automatically. Data lands in SQLite.
4. **Taxonomy:** review LLM-proposed categories, adjust, and lock.
5. **Classify:** confirm cost estimate; watch progress.
6. **Cluster:** run repeated-mistake detection.
7. **Dashboard / Repeated mistakes / Velocity:** explore results, correct labels where needed.
8. **Artifacts:** review, edit, and download skill files and checklist.

### Mockups

The mockups below are illustrative. They use placeholder data (a fictional repo, counts, and comments) and show intended layout and behavior, not final visual design. Image files are in the `mockups/` folder next to this document and must stay in that folder for the links to render.

**1. Import (Section 5.1, requirements A1-A14, D3, D5).** Before the import starts, the user sees an API call estimate, remaining anonymous quota, and the cost of optional enrichment. While running, the job shows per-step progress, the quota left and reset time, and pause/cancel controls; it resumes automatically after a quota reset.

![Import screen mockup](mockups/01-import.png)

**2. Taxonomy editor (B3, D7).** The user reviews LLM-proposed categories with real sample comments and diff hunks, then renames, merges, splits, adds, or deletes categories before locking the taxonomy for bulk classification.

![Taxonomy editor mockup](mockups/02-taxonomy-editor.png)

**3. Dashboard (B5, B7, B8, D8, D11).** Summary metrics, category counts split by human vs. AI/bot authorship, and the top repeated mistakes, with filters for date range, author, category, and path. Metrics that are approximate in anonymous mode (such as first response time) carry an "approx." label.

![Dashboard mockup](mockups/03-dashboard.png)

**4. Artifacts (C1-C3, C7, D13).** Generated skill files, the checklist, and the summary report can be edited in place, previewed, regenerated per file, and downloaded individually or as a ZIP.

![Artifacts screen mockup](mockups/04-artifacts.png)

Screens not yet mocked up: Projects list, Comment explorer, Repeated mistakes, Velocity, Validation, and Settings.

## 12. Deliverables

1. Next.js (TypeScript) web application, including API routes and a background worker, covering all workflows.
2. SQLite database populated for a reference repo.
3. Summary report (viewable in UI, downloadable as Markdown).
4. `skills/review-<category>/SKILL.md` for each category (viewable, editable, downloadable).
5. `CHECKLIST.md` human code review checklist.
6. README with setup (Node.js + `npm install` + `npm run dev`), usage, and known limitations.

## 13. Milestones (indicative)

| Phase | Scope | Est. |
|---|---|---|
| 1 | Next.js project setup, SQLite schema, anonymous REST extraction (Octokit) to SQLite, worker and job runner, rate-limit tracking, call estimate and resumable imports | 3-4 days |
| 2 | UI shell: Settings, Projects, Import screen with live progress | 2-3 days |
| 3 | SQL reports plus Dashboard and Velocity screens | 3 days |
| 4 | Noise filter, taxonomy discovery, Taxonomy editor, LLM classification with cost estimate | 4-5 days |
| 5 | Comment explorer, manual correction, repeated-mistake clustering and view | 3-4 days |
| 6 | Skill file and checklist generation, Artifacts view with editor and download | 3 days |
| 7 | Validation view, validation against labeled sample, polish, setup docs, demo | 2-3 days |

Phases 1-3 alone produce a demo-able result: import a repo from the UI and see velocity and comment-count dashboards.

## 14. Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Anonymous GitHub rate limit (60 requests/hour per IP) | Slow imports; per-PR enrichment impractical for large repos | Repo-level endpoints, call estimate before import, resumable jobs, ETag caching, scope filters; optional token for 5,000/hour; pick a reference repo of modest size |
| Reduced data fidelity in anonymous mode (no reviews, PR size, or thread status by default) | Some velocity metrics approximate or missing | Label approximations in the UI; optional enrichment; document limitations; token mode as an upgrade path |
| Shared IP (office or VPN) already consumes the anonymous quota | Import fails or stalls immediately | Show remaining quota before import; resume after reset; allow switching to token mode |
| AI reviewers run under human tokens, so undetectable as bots | Understated AI share | Configurable patterns; document as known limitation; optional heuristic on comment style |
| LLM misclassification or inconsistent categories | Unreliable counts | Locked taxonomy, structured output, validation sample, confidence scores |
| Comments lack context (e.g., "same here") | Poor classification | Include diff hunk and parent comment in prompt; mark low-confidence as "unclear" |
| LLM cost on large repos | Budget overrun | Cheap model for bulk, caching, cost cap, dry-run estimate |
| Sensitive code sent to a third-party LLM | Privacy / compliance | Redaction hook, run only on permitted repos, allow local-model option |
| Token and API keys exposed through the UI or logs | Security incident | Server-side storage, encryption at rest, masking, never returned to the browser, redacted logs |
| Long jobs fail or stall with no visible feedback | Poor UX, lost trust | Persisted jobs, live progress, resumable runs, clear error messages |
| Long-running jobs do not fit Next.js request lifecycle or serverless hosting | Jobs killed or timed out | Run as a persistent Node server with a separate worker process; persist jobs in SQLite; do not deploy to serverless platforms |
| TypeScript clustering is less mature than Python tooling | Weaker repeated-mistake grouping | Start with embeddings plus cosine threshold and LLM-assisted grouping; revisit if quality is insufficient |
| UI scope inflates the POC timeline | Delay | Prioritize Must items; build simple tables/charts before polish; defer Should/Could |
| Metrics misused to rank individual developers | Team trust damage | Report at team/category level by default; make per-author views opt-in |
| Generated skills are generic or inaccurate | Low adoption | Ground in real examples; human review step before use |

## 15. Open Questions

1. Which public repo will be the reference for the POC? (Recommendation: one with roughly 100-300 PRs and active human and bot reviewers, so the anonymous quota is sufficient.)
2. Which LLM provider and model(s) should be used, and what is the cost budget?
3. Should the taxonomy be fully discovered from data, or seeded with the starting list in Section 8?
4. What is the target format for skill files (Claude skills, Cursor rules, Copilot instructions, or all)?
5. Should "time to close" exclude weekends, draft periods, or PRs closed without merging?
6. Is per-author analysis in scope, or restricted to team-level reporting?
7. Should bot-authored PRs (e.g., Dependabot) be excluded from velocity metrics?
8. Where will the app run: locally on a laptop, or on a shared Node server (VM/VPS, not serverless)? (Affects auth and secret storage.)
9. Is a single user enough for the POC, or do several teammates need simultaneous access?
10. Any preferred UI component library or design system (default: Tailwind + shadcn/ui)?
11. Which embeddings provider should be used for clustering, given the LLM provider chosen in question 2?
12. Is a GitHub account available to anyone on the team? A free account can create a read-only token for public repos in about a minute, which would remove most anonymous-mode limits.

## 16. Future Considerations (Post-POC)

- Scheduled incremental refresh and trend dashboards.
- Multi-repo and org-level rollups.
- CI integration: run generated skills as a pre-review check on new PRs.
- Feedback loop: measure whether recurring categories decline after checklist adoption.
- GitHub sign-in (OAuth device flow) so users can authenticate from the UI without creating a token manually, and to support private repos.
- Support for GitLab and Bitbucket.
- Linking comments to the follow-up commits that resolved them, to measure fix effort.
