# PR Feedback Analyzer

Point it at a public GitHub repository and it tells you **what reviewers keep saying**: it imports pull-request review comments, sorts them into categories, finds the mistakes that recur across PRs, shows how much of the feedback comes from AI reviewers, and writes review **skill files** (for an AI reviewer), a ranked **checklist** (for people) and a **summary report** from the evidence.

It is a local, single-user web app: one SQLite file, no Docker, no Redis, no accounts. The only outside services are GitHub (public data) and Google Vertex AI (Gemini) for the language-model steps.

> Everything the app does is described, screen by screen, in [docs/FUNCTIONAL_DOCUMENTATION.md](docs/FUNCTIONAL_DOCUMENTATION.md). The build plan and per-step notes are in [specs/](specs/); the product requirements are in [PRD_PR_Feedback_Analyzer.md](PRD_PR_Feedback_Analyzer.md).

## What you need

| Need | Notes |
|---|---|
| **Node.js 20 or newer** and npm | Check with `node --version`. |
| **A Google Cloud project with Vertex AI** | Used for categories, classification, grouping and writing the files. See [Set up Vertex AI](#set-up-vertex-ai-gemini). |
| A GitHub token (optional) | Without one the app uses GitHub's anonymous limit of 60 requests/hour, enough for a few hundred recent PRs; it pauses and resumes by itself when the limit is hit. A token (no scopes needed for public repos) raises it to 5,000/hour. |

## Install and run

```bash
npm install
npm run dev
```

Open <http://localhost:3000>. `npm run dev` starts two processes together: the web app and the background **worker** that runs the long jobs (import, classify, ...). Both must be running; if you start them separately use `npm run worker` next to `npx next dev`.

On first start the app creates `data/app.db` and a random `APP_SECRET` in `.env.local`. The secret encrypts your stored GitHub token and Google key; **keep `.env.local` with the database**, or the stored secrets cannot be read back (you would simply enter them again in Settings). See `.env.example` for the available variables.

### Set up Vertex AI (Gemini)

1. In the [Google Cloud console](https://console.cloud.google.com/) pick or create a project and **enable the Vertex AI API**.
2. Create a **service account** and give it the role **Vertex AI User**. Create a **JSON key** for it and save the file somewhere safe (the `secrets/` folder is git-ignored).
3. In the app go to **Settings > LLM**, upload the JSON key (or give the file path), and set the **region** (for example `us-central1`) and models. Defaults: `gemini-2.5-flash` for bulk classification, `gemini-2.5-pro` for naming groups and writing files, `gemini-embedding-001` for grouping. Use **Test connection** to check each one.
4. Optionally set a **budget cap** (default $5 per project). Every LLM step shows a cost estimate you must confirm, and stops if it would exceed the cap.

## Using it: from a repository to the dashboard

1. **Settings** (once): add the Google key as above. A GitHub token is optional.
2. **Projects**: paste a public repository URL, for example `https://github.com/n8n-io/n8n`, and press *Add repository*.
3. **Import**: choose how much history (date range, max PRs, branch). The page estimates the GitHub calls and time; press *Update estimate* after changing the scope, then *Start import*. Progress, remaining quota and the reset time are shown; the job pauses and resumes by itself when the anonymous quota runs out, and survives a browser refresh.
4. **Filter**: removes noise (LGTM, thanks, bot boilerplate) and flags AI/bot authors. Review what was dropped and override anything.
5. **Taxonomy**: the model proposes categories from a sample of comments. Rename, merge, split, add or delete, then **lock** the taxonomy so counts stay comparable.
6. **Classify**: every kept comment gets a category, severity and confidence. Confirm the cost first. The **Dashboard** now shows feedback by category, human versus AI share, trends and **Velocity** (time to merge, time to first review).
7. **Cluster**: groups similar comments within each category into **repeated mistakes**.
8. **Generate**: writes skill files, the checklist and the report. Then open **Artifacts** to read, edit, regenerate one file, restore older versions, and **download everything as a ZIP**.

Along the way: the **Explorer** lets you search every comment and correct a wrong category; **Validation** measures how accurate the classification and AI detection are (you label a blind sample) and records the ten acceptance criteria.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Web app and worker with live reload. |
| `npm run build` then `npm start` | Production build, then web app and worker. |
| `npm test` | Unit and integration tests (Vitest; no network, no credentials). |
| `npm run test:e2e` | Full browser run of the whole flow against a fake GitHub and a fake model (needs Microsoft Edge or Google Chrome installed; takes a few minutes). |
| `npm run typecheck`, `npm run lint` | Static checks. |
| `npm run db:migrate` | Apply database migrations (also done automatically on start). |

## Data and privacy

* All data lives in `data/app.db` on your machine. The GitHub token and Google key are encrypted in it and never returned to the browser.
* What leaves your machine: requests to the GitHub API for the repository you chose, and, for the model steps, **comment text, diff snippets and PR titles sent to Google Vertex AI**. Secrets and email addresses are removed first (a redaction hook), and generated skill files and the checklist are anonymized (no author names, `@handles` replaced). Do not point it at a private repository whose contents you may not send to your Google Cloud project.
* The anonymous GitHub mode reads public data only.

## Known limitations

* **Anonymous mode is approximate.** Without a token, PR size and the exact time of the first review are not fetched (enrichment costs many calls), so those velocity numbers are labelled *approximate* or *unavailable*. Time-to-merge and counts are exact.
* **AI reviewers can be missed.** Detection uses GitHub's account type plus login patterns you can edit in Settings. An AI that comments from a normal-looking human account cannot be detected. Check the *Validation > AI / bot detection* result for your repository.
* **Classification is a model's opinion.** Check it on the Validation page before relying on the numbers; neighbouring categories (for example architecture versus correctness) are sometimes arguable. A taxonomy edit relabels every comment.
* **Clusters group by meaning, not by proof.** A bot that posts one comment on many lines counts each post. Skim a group's examples before treating it as one mistake.
* **Generated skill files are drafts.** Examples and counts come straight from your data, but the explanatory sentences are written by a model that sees only part of each code hunk. Review and edit them.
* **Costs are estimates.** Gemini 2.5 models bill hidden "thinking" tokens as output; the estimates are calibrated from real runs but approximate. The budget cap is a safety net, not an exact meter. Prices can be overridden with the `llm.prices` setting (no UI).
* Single user, local only, no authentication. Not designed to be exposed to a network.

## Troubleshooting

| Symptom | What to do |
|---|---|
| "Anonymous GitHub rate limit reached" | Wait: the job resumes by itself when the quota resets (the time is shown), or add a token in Settings. |
| "Repository not found or is private" | Check the URL; only public repositories can be imported without a token. |
| "Vertex AI isn't configured" / permission errors | Check Settings > LLM > Test connection: the API must be enabled and the service account needs *Vertex AI User*. |
| Jobs sit at "queued" | The worker is not running. Use `npm run dev`, or start `npm run worker`. |
| Stored secrets "can't be read" | `APP_SECRET` in `.env.local` changed or was lost; enter the token and key again. |

## Project layout

```
src/app/            pages and API routes (Next.js App Router)
src/server/         database, GitHub client, jobs, filter, taxonomy, classify, cluster, artifacts, validation
src/components/     UI components
worker/             background worker entry point
drizzle/            database migrations
scripts/            migrate and the end-to-end test
specs/  docs/       build plan and functional documentation
reference/          generated example output for the n8n repository
```
