# 01 Foundation: project, database, settings, secrets

**PRD:** Section 6, Section 7 (stack, secrets), A8, D6, NFR secrets/portability
**Depends on:** none

## Goal
A runnable Next.js + TypeScript app with a migrated SQLite schema, an encrypted settings store, and shared utilities everything else builds on.

## Tasks
1. Scaffold Next.js (App Router, TS strict), Tailwind, shadcn/ui, ESLint, Prettier, Vitest. Node 20+.
2. `npm run dev` starts web + worker via `concurrently` (worker is a stub until spec 02). Also `build`, `start`, `db:migrate`, `test` scripts.
3. Drizzle + better-sqlite3. DB file path from env (default `./data/app.db`). Enable `PRAGMA journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout`.
4. Implement PRD section 6 schema in Drizzle with `project_id` on `prs`, `comments`, `comment_analysis`, `manual_labels`, `sync_state`. Add:
   - unique `(project_id, number)` on `prs`
   - indexes on `comments(pr_id)`, `comments(project_id, created_at)`, `comment_analysis(category)`
   - `prompt_version` column on `comment_analysis`
   - `jobs.payload` (JSON) and `jobs.log` support (or a `job_logs` table)
   - `sync_state` extended with per-endpoint ETag / `since` cursor and import cursor (page, endpoint) for resumability
5. Secrets: AES-256-GCM encryption helper; key derived from `APP_SECRET` in `.env.local` (generate on first run if missing and print a notice). `settings` repo with `getSecret`/`setSecret`; secrets are never returned by any API (return `{set: true, last4}` only).
6. Settings API route handlers (GET masked, PUT) with Zod validation: GitHub token, LLM config, bot patterns + allow-list, noise rules, budget cap.
   - **LLM config (Vertex AI):** GCP project ID, location/region, model IDs (bulk, strong, embedding), and service-account credentials. Credentials are supplied either as a file path (default from `GOOGLE_APPLICATION_CREDENTIALS`) or by uploading the JSON, which is stored encrypted via `setSecret`. Only `project_id` and `client_email` may be shown in the UI; the private key is never returned.
   - Repo hygiene: add `.gitignore` (`.env*`, `data/`, `secrets/`, `*.json` credential patterns such as `rfp-ai-*.json`) and move the existing credentials file out of the repo root into `secrets/`.
7. Logger with automatic redaction of known secret values and `Authorization` headers.
8. Shared types: `ApiError` shape with `code` + user-actionable `message` (feeds D15).

## Acceptance criteria
- Fresh clone: `npm install && npm run dev` serves the app and creates the DB with all tables.
- Saving a secret stores ciphertext in SQLite (verified by test) and no API response contains the plaintext.
- Unit tests cover encryption round-trip and settings masking.
- Two processes can read/write the DB concurrently without `SQLITE_BUSY` errors under a simple stress test.

## Out of scope
UI for settings (spec 04), job logic (spec 02).
