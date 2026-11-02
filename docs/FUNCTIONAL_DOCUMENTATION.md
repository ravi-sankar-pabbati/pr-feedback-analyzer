# PR Feedback Analyzer: Functional Documentation

**Scope:** what the application does today (specs 01 to 08 of the [implementation plan](../specs/00-overview.md)), how to use it, the rules it applies, and what it cannot do yet.
**Last updated:** 2026-10-05
**Product requirements:** [PRD](../PRD_PR_Feedback_Analyzer.md) · **Technical specs and build notes:** [specs/](../specs/)

---

## 1. What the application does

PR Feedback Analyzer turns the review history of a public GitHub repository into evidence about **what reviewers keep telling developers**.

You give it a repository URL. It then:

1. **Imports** the pull requests and their review comments from GitHub.
2. **Filters out noise** (thank-yous, CI status reports, commands) and tells apart comments written by people, by bots and by AI reviewers.
3. **Proposes categories** of feedback, such as "Missing Test Coverage" or "Security", by letting an LLM read a sample of real comments. You edit and lock the list.
4. **Classifies** every remaining comment into one of those categories, with a severity and a one-line summary.
5. **Reports** how much feedback falls in each category, how much comes from AI/bots versus people, and how fast pull requests move.

Everything runs on your own machine from a web interface. There is no command line workflow, and nothing is posted back to GitHub.

### What you get today and what is still to come

| Capability | Status |
|---|---|
| Import PRs and comments from a public repository, within GitHub's free rate limit | Built |
| Noise filtering and bot/AI detection | Built |
| Category discovery, editing and locking | Built |
| Classification of every comment, with cost control | Built |
| Dashboard (feedback by category, human vs AI) and Velocity (time to merge, first response) | Built |
| Browse, search and correct individual comments (Explorer) | Built |
| Find recurring mistakes (clusters) | Built |
| Generate review skill files, a human checklist and a summary report (Generate step; download as files or ZIP) | Built |
| Preview, edit, regenerate one file, version history and restore (Artifacts page) | Built |
| Accuracy validation (blind sample), skill ratings, acceptance checklist, README, browser smoke test | Built |

The whole pipeline is built: from a repository URL to a dashboard, repeated mistakes, review skill files, a checklist and a report, plus tools to measure how far to trust the results.

---

## 2. Key concepts

| Term | Meaning |
|---|---|
| **Project** | One imported repository. You can have several; each keeps its own data. |
| **Pipeline** | The six steps shown at the top of every project page: Import, Filter, Taxonomy, Classify, Cluster, Generate. A step unlocks when the previous one is done. |
| **Comment types** | *Inline* comments on a line of code (they carry the code context); *conversation* comments on the PR page; *review* summaries submitted with an approval or change request. |
| **Noise** | A comment that carries no review feedback: "LGTM", "thanks", a coverage table, `/cla-check`. Noise is excluded from analysis. |
| **Kept comment** | A comment that survived the filter. All later steps work only on kept comments. |
| **Bot / AI reviewer** | An automated account (Codecov, GitHub Actions) or an AI code reviewer (for example `cubic-dev-ai[bot]`). Reported separately from people throughout. |
| **Taxonomy** | The list of feedback categories (about 8 to 12 plus "Unclear"). Proposed by the LLM, edited by you, then **locked**. |
| **Classification / label** | The category (and severity, summary, confidence) the LLM assigns to a kept comment. |
| **Confidence** | The model's own certainty, 0 to 1. Below 0.5 the comment is filed under "Unclear". |
| **Job** | A long-running task (import, filter, discovery, classification) that runs in the background, shows live progress, and survives closing the browser. |
| **Quota** | GitHub's request allowance: 60 per hour without a token, 5,000 per hour with one. |
| **Budget cap** | A per-project limit on LLM spend (default **$5**). |
| **Enrichment** | An optional extra import pass that fetches each PR's size and its formal reviews. Costs many more GitHub requests. |

---

## 3. Getting started

### Prerequisites

* Node.js 20 or newer and npm. No Docker, Python or Redis.
* For the analysis steps (taxonomy and classification): a Google Cloud project with the **Vertex AI API enabled** and a **service-account key** (JSON) whose account has the **Vertex AI User** role.
* Optional: a GitHub personal access token (read-only, public repos) for a much higher rate limit.

### First run

1. `npm install`, then `npm run dev`. This starts the web app (http://localhost:3000) and the background worker together. A secret used to encrypt stored credentials is generated automatically into `.env.local`.
2. Open **Settings > LLM** and enter the GCP project ID, region (default `us-central1`), and the path to the service-account key file (or upload it). Press **Test connection**; each configured model should show OK.
3. (Optional) Open **Settings > GitHub** and add a token.
4. Go to **Projects**, paste a public repository URL, and follow the pipeline.

Importing and filtering need no LLM credentials at all.

---

## 4. Using the application, screen by screen

The top bar has **Projects**, then (inside a project) **Dashboard**, **Velocity**, **Explorer**, **Artifacts**, and the **Settings** gear.

### 4.1 Projects

![Projects](images/projects.png)

* Paste a public repository URL (`https://github.com/owner/repo`) and press **Add repository**. The app checks that it exists and is public and gives a plain-language error otherwise ("Repository not found or is private").
* Each project card shows PR count, comment count, last sync and import status. Click one to open its pipeline.

### 4.2 Pipeline overview

![Pipeline overview](images/pipeline-overview.png)

The six steps, each with a status: *Locked* (an earlier step isn't finished), *Ready*, *Running*, *Paused*, *Failed* or *Done*. Later steps that are not built yet show *Coming soon*. Status is derived from the data, so it always reflects reality, for example Filter returns to *Ready* if a sync brings in new comments.

### 4.3 Import

![Import scope and estimate](images/import-estimate.png)

**Choose a scope**

* **Date range** (last 7 / 30 / 90 days, 12 months, all time), **Max PRs** (newest first, default 300) and an optional **base branch**.
* **Enrich** (optional): also fetch each PR's size and formal reviews. This needs about two extra GitHub requests per PR and is usually only practical with a token.

**See the cost before you start.** The app estimates the GitHub requests needed, shows how many you have left this hour and how long the import will take, **including time spent waiting for the hourly allowance to reset**. The estimate itself costs a handful of requests, so it is calculated once when you open the page and again only when you ask.

**Run and watch.**

![Import waiting for quota](images/import-quota-wait.png)

* Progress is shown per stage (pull requests, review comments, conversation comments).
* If the free allowance runs out, the import **pauses by itself, shows when it will resume, and continues automatically**. Nothing is fetched twice. You can close the browser; progress is saved.
* **Pause / Resume / Cancel / Retry** are available. After a failure, Retry continues where it stopped.
* **Sync now** (once a project has data) fetches only what changed since the last import.
* **Add GitHub token** verifies a token and saves it (encrypted); the allowance then rises to 5,000 per hour.

Re-importing never creates duplicates.

### 4.4 Filter

![Filter results](images/filter.png)

Press **Run filter** (it takes a fraction of a second). The page then shows:

* **Counts:** all comments, excluded as noise, from bots/AI, and kept for analysis.
* **Why comments were excluded:** each rule with its count. Click a rule to browse the comments it removed.
* **Bot and AI accounts:** every automated account with how many of its comments were kept versus excluded.
* **Excluded comments:** each with the reason. **Include anyway** overrides the rules for that comment, and the choice survives re-runs (a "Decided by me" tab lists them, with **Follow rules** to undo).

Re-run the filter after changing rules in Settings or after a sync.

### 4.5 Taxonomy

![Taxonomy editor](images/taxonomy-editor.png)

**Discover.** The first time, the page shows a card with the **cost estimate** (comments sampled, expected LLM cost, budget left). Press **Confirm and discover**. The app sends a sample of about 300 kept comments to the strong model (Gemini 2.5 Pro), roughly half from people and half from bots when both exist, spread across many PRs. It takes **2 to 4 minutes** and costs about **$0.30 to $0.35**. You can leave the page; the job keeps running.

**Edit.** Select a category on the left to see its name, description and example comments (with the code each one was about and the model's confidence). You can:

* **Rename** it or edit its **description** (the classifier reads descriptions, so make them precise).
* **Add** your own category.
* **Merge into** another category (examples move across).
* **Split** a broad category into 2 to 4 narrower ones (a second, smaller LLM call, about a minute).
* **Delete** it (its examples move to Unclear).
* **Re-run discovery**, which replaces all proposals, including your edits (after a warning and a fresh cost estimate).

**Unclear** is a reserved category for ambiguous comments. It always exists and cannot be renamed, merged away or deleted.

**Lock.** Press **Lock taxonomy** (needs at least two real categories). While locked, nothing can be edited, so counts stay comparable across runs. **Unlock to edit** is available, with the consequence that existing labels become stale.

### 4.6 Classify

![Classify](images/classify.png)

Before anything is spent, the page shows how many comments will be labelled, in how many LLM calls, the **estimated cost**, and the **budget left**. An optional box limits the run to the first N comments, which is useful for a cheap trial. Press **Confirm and classify**.

* Each kept comment gets: a **category**, an optional **secondary category**, a **severity** (low / medium / high), an **actionable** flag, a one-line **summary** and a **confidence**.
* The run shows live progress and an estimated time left. A full run on 757 comments takes about 3.5 minutes and costs about **$0.42**.
* **Finished labels are cached.** Running again with nothing new makes **no LLM calls** and tells you so. Only new or changed comments are classified.
* If the next batch would push spending past the budget cap, the run **stops by itself**, keeps what it has, and explains how many comments are left. Raise the cap in Settings and press **Resume**.
* **Spot-check export:** download a CSV of 100 random labels, or the 100 least confident, with a blank `your_category` column to fill in and compare.

Labels become **stale** (and are redone on the next run) if the taxonomy, the model or the prompt changes.

### 4.7 Dashboard

![Dashboard](images/dashboard.png)

Four headline numbers: **comments analyzed** (kept comments in the selected range), **AI-authored share**, **median time to close** and **first response** (marked *approx.*). Below them:

* **Feedback by category:** bars split into human (blue) and AI/bot (orange).
* **Comments over time**, **most active AI reviewers** (bots only; individual people are never ranked) and **where feedback lands** (code areas).
* **Top repeated mistakes:** appears once clustering is built (spec 10).
* **Velocity summary** with a link to the Velocity page.

**Filters** (date range, comment author, category, path) apply to the feedback widgets and are stored in the page address, so you can bookmark or share a view. The author filter is a *filter*, not a leaderboard.

### 4.8 Velocity

![Velocity](images/velocity.png)

How fast pull requests move: PR count, **median time to merge**, **median time to close for PRs closed without merging**, **median first response**, histograms of time to merge and time to first response, **review rounds** and **breakdown by PR size**, and a sortable, paginated table of PRs with links to GitHub.

* Bot-authored PRs (for example Dependabot) are **excluded by default**; tick *Include bot-authored PRs* to add them.
* **Review rounds and PR-size charts need enrichment.** Until the project is enriched, they show a clear "Needs enrichment" note and a link to the Import page instead of numbers.
* Metrics that are estimated are labelled **approx.** and explain why on hover.

### 4.9 Settings

![Settings: bot detection and noise rules](images/settings-filtering.png)

| Section | What you can do |
|---|---|
| **GitHub** | Add, replace, test or remove a token. The token is stored encrypted and is never sent back to the browser. |
| **LLM (Gemini on Vertex AI)** | Project ID, region, three model names (strong for taxonomy, bulk for classification, embedding for clustering later), and the service-account key by path or upload. **Test connection** checks each model and explains failures (missing role, API not enabled, wrong model or region). |
| **Bot and AI detection** | Login patterns that mark an account as a bot, and an always-human list. |
| **Noise filter rules** | Switch each built-in rule on or off and add your own regular-expression rules. |
| **Try it** | Run a made-up comment through the rules (using your unsaved edits) to see whether it would be kept and why. |
| **LLM budget cap** | Per-project spending limit (default $5). |

### 4.10 Explorer

![Comment explorer](images/explorer.png)

Every kept comment in one searchable table: PR, author (with an AI tag for bots), date, file path, category, severity, confidence and the start of the comment. Click a column heading to sort; the table loads 25 rows at a time from the server, so it stays fast with thousands of comments.

**Search and filters** (all combine): full-text search of the comment text (word starts match, so `concur` finds "concurrent"), date range, category, humans or AI only, severity, confidence band (low under 60%, medium 60-85%, high over 85%), file path prefix, **Unclear only** and **Corrected only**. The category in the table is the label in effect: your correction if you made one, otherwise the model's.

![Comment detail](images/explorer-drawer.png)

**Detail panel** (click a row): the full comment, the comment it replies to and the rest of its thread, the code it was left on (additions green, removals red), the model's one-line summary, severity, confidence and which model and prompt produced the label, and a link that opens the comment on GitHub.

**Correcting a label.** Pick the right category from the drop-down in the detail panel. Your correction replaces the model's label on the Dashboard and in every later report immediately (refresh the Dashboard to see the counts move), and it survives re-classification. "Undo correction" returns to the model's label. To fix many at once, tick rows (or the header checkbox for the page) and use "Relabel as..." in the bar that appears. The header shows how many comments you have corrected and how many of those changed the model's label; that ratio is the raw material for the accuracy check in spec 13.

If you rename or merge a category in the Taxonomy editor, your corrections follow it; deleting a category moves its corrections to Unclear.

### 4.11 Cluster (repeated mistakes)

![Cluster step](images/cluster-run.png)

Within each category, comments whose one-line summaries mean about the same thing are grouped. A group counts as a **repeated mistake** only if it has enough comments (default 3) from enough different pull requests (default 2). Each group is then named and described by the strong model. Three settings: *similarity needed* (default 0.4, higher gives tighter groups covering fewer comments), *minimum comments per group* and *minimum different pull requests*. The cost estimate (embeddings are cheap; naming dominates) must be confirmed before a run, and the step stays locked until classification is complete.

**How the grouping works** (also shown on the page under "How this works"):

1. Every classified comment has a one-line summary written during classification (cleaner than the raw comment).
2. An embedding model turns each summary into numbers so similar meanings get similar numbers, whatever the wording. They are cached.
3. Within each category, a comment joins a group when it is similar enough to the group's average. Before comparing, what all comments have in common is subtracted; without this, short summaries all look alike and a whole category merges into one group. Categories are never mixed.
4. A group counts as a repeated mistake only with the minimum number of comments from the minimum number of different pull requests (default 3 and 2): twelve comments on one PR is one incident, not a habit.
5. The strong model reads a sample of each group and writes its title and description.

Raise *similarity needed* for tighter groups that cover fewer comments, lower it for looser groups that cover more. Comments in no group were one-off feedback. A group means "reviewers said something like this N times"; check its examples to confirm it is one mistake, and note that a bot posting the same comment on several lines counts each post.

![Repeated mistakes](images/cluster-results.png)

Each card shows the title, what reviewers keep saying and what to do instead, the comment and PR counts, the human/AI split and the code areas it concentrates in. Opening a card shows the most typical comment, a bar chart by directory, the affected pull requests, and example comments with GitHub links. **Who wrote them** is off by default; tick "Show who wrote them" to reveal authors. "Open all N comments in the Explorer" lists exactly the group's comments. The Dashboard's *Top repeated mistakes* list is filled from these groups.

Running it again replaces the groups (nothing is duplicated) and re-embeds only comments whose summary changed. If comments are relabelled after a run, the step shows that the groups may be out of date.

### 4.12 Generate

![Generate step](images/generate.png)

Turns the analysis into files you can hand to people or to an AI reviewer. The step unlocks once repeated mistakes have been found. You see the file count and a cost estimate (about $0.5 for the 14 files of the n8n project) and confirm before it runs.

* **One skill file per category** (`skills/review-<category>/SKILL.md`), for categories with at least 3 comments (Unclear never gets one). Each file has a name and one-line description, *When to apply*, *What to flag*, *What good looks like*, *Example violations* (real, anonymized reviewer comments with the code they were left on, a plain description of the problem and a suggested review comment) and *Evidence* ("Raised 37 times across 20 PRs (1 by people, 36 by AI reviewers)", plus the most repeated patterns).
* **CHECKLIST.md**: the repeated mistakes ranked by frequency, each as a tick-box check with its category and how often it was flagged.
* **REPORT.md**: overview, AI versus human share, feedback by category, top repeated mistakes, where feedback lands, most active AI reviewers, velocity and a short "about these numbers" note, with an optional short opening summary.
* **Tables**: the ZIP also contains `tables/categories.csv` and `tables/repeated-mistakes.csv`.

**What the model writes and what it does not.** The model writes the prose (descriptions, what to flag, suggested comments, the checklist wording, the summary paragraph). All numbers, the quoted comments, the code and the Evidence section are inserted from your data, so they are exact and cannot be invented. Examples are chosen to be varied: the most typical comment of each repeated mistake first, then comments from different pull requests, skipping duplicates.

**Privacy.** Comment text is anonymized before it is sent to the model and before it is stored in a skill: secrets and emails are removed, `@names` become `@user`, profile links are removed and bot HTML is cleaned. Author names never appear in skills or the checklist. The report names bot accounts (for example `cubic-dev-ai[bot]`) in "most active AI reviewers"; people are never named.

**Versions and edits.** Every generation is stored as a new version; earlier versions are kept. A file that you edited is skipped by a full run (so an edit is never lost) and is only replaced when you regenerate that one file on purpose. A skill that does not follow the template (for example after a hand edit) is flagged "needs a look" with the reason. On this page you can read each file, download it, or **Download all (ZIP)**; the Artifacts page (next section) is where you edit and manage versions.

### 4.13 Artifacts

![Artifacts page](images/artifacts.png)

The **Artifacts** tab is the working view for the generated files. The left list has the *Summary report*, the *Review checklist* and the skill files (the first five, then "N more"), with **Download all (ZIP)** underneath. Choosing a file shows it rendered; the toolbar has:

* **Edit / Preview**: edit the Markdown in a text box, or see it rendered (tables, lists, code). A skill file is checked against the template as you type; a missing section or frontmatter is listed in a warning above the editor. The footer says how many real comments the file was generated from, and shows **Edited, not yet saved** until you press **Save**. Leaving the file or closing the tab with unsaved changes asks first.
* **Regenerate**: rewrites just this file. A dialog shows the cost estimate and budget; if you edited the file it warns that the new version becomes current and your text stays in History; if you have unsaved changes it warns they will be discarded.
* **Download**: the stored Markdown exactly as saved.
* **History**: every version with who made it (generated or edited by you) and when.

![Version history](images/artifacts-history.png)

**View** shows an older version without changing anything, and **Restore** makes it current again by saving it as a new version, so nothing is ever deleted. If a regeneration finishes while you are editing, saving is refused with an explanation instead of silently stacking your edit on top of text you have not seen.

---

### 4.14 Validation

![Validation](images/validation.png)

The **Validation** tab measures how far you can trust the system, on your own data. It has three parts.

* **Category accuracy.** The app draws a random sample (default 100 comments). You see each comment with its code and choose the category you think fits, **without seeing the system's answer** (or its summary or confidence). Results stay hidden until you finish (you can peek, but peeking defeats the point). The result shows the agreement percentage with a 95% range (100 labels cannot prove much more than "about 70-90%"), agreement for each category the system chose, the most common disagreements ("system said Architecture, you said Correctness"), and a CSV export. The target is at least 80%. Skipped items are left out of the percentage. These answers are stored separately from your Explorer corrections so they cannot bias the measurement.
* **AI / bot detection.** A sample of comments the system marked as AI or bot; you say for each whether the account really is one. This measures precision (target at least 95%) and lists the accounts that were wrongly flagged, so you can fix the patterns in Settings.
* **Skill file ratings.** Each reviewer enters their name and rates every skill file *Usable*, *Minor edits* or *Unusable*. A file passes when at least two reviewers rated it and none called it unusable; the share is taken over all files, so unrated files count against the 70% target.

### 4.15 Acceptance checklist

![Acceptance checklist](images/acceptance.png)

From the Validation tab, **Acceptance checklist** lists the ten success criteria from the product requirements. For each one it shows what the app measured (duplicate check, agreement from your validation sample, number of groups, spend against the cap, pipeline time, ratings) and its own verdict, and lets you record yours with a note (for example who tried the README, or that you refreshed during a job). Criteria only a person can judge stay "Not decided" until you decide. **Download ACCEPTANCE.md** gives a Markdown record to keep with the project.

### 4.16 Checks that run without the app's data

`npm test` runs the automated tests (no network or credentials needed). `npm run test:e2e` builds the app, runs it against a fake GitHub server and a fake model, and drives a real browser through settings, adding a repository, import, filter, taxonomy, classification, grouping, generation and download, failing if any step breaks or the browser reports errors. See the README.

---

## 5. Rules and definitions

### 5.1 GitHub access and rate limits

* **Without a token** the app uses GitHub's anonymous allowance: **60 requests per hour** per IP address. This is enough for a few hundred recent PRs (a 300-PR import of a busy repository needs about 35 requests).
* The app reads comments with a few repo-wide requests instead of per-PR requests, which is what makes the free allowance workable.
* Only the **newest N PRs** (or those in the date range) are imported. Comments on PRs outside that scope are skipped.
* A sync that finds nothing new costs one request without a token (GitHub counts "not modified" replies for anonymous callers) and none with a token.
* With a **token** the allowance is 5,000 per hour and enrichment becomes practical.

### 5.2 What counts as feedback (the filter)

A comment is excluded as noise by the **first** matching rule in this order. Each can be switched off in Settings.

| # | Rule | Excludes |
|---|---|---|
| 1 | Empty comment | No text at all. |
| 2 | Emoji or punctuation only | A lone thumbs-up, "...". |
| 3 | **Reply from the PR's author** | Any comment written by the PR's own author. These are answers to reviewers ("Fixed in abc123"), not feedback. |
| 4 | Bot status or summary comment | A bot's comment on the PR conversation: coverage tables, CI results, "review started", summaries. |
| 5 | Command to a bot or CI | `/cla-check`, `recheck`, `rebase`. |
| 6 | Request addressed to a bot | `@cubic-dev-ai review this` (the mention must be followed by a request such as review, check or retrigger). |
| 7 | Closing or duplicate notice | "Closed in favor of #123". |
| 8 | Merge or branch notice | "Merge branch 'main' into ...", "This PR was removed from the merge queue". |
| 9 | Acknowledgement or thanks | "LGTM", "+1", "Thanks!", "Done", "Addressed in abc1234". Only when **every** word is an acknowledgement word. |

After the built-ins, your own regular-expression rules apply.

Deliberate choices:

* **A bot's inline code comment is kept** as real review feedback (for example an AI reviewer's "P2: missing null check"), because it points at specific code. Only its conversation-level comments are noise.
* **"Thanks, but this will break X"** is kept: acknowledgement words alone are noise, anything else is not.
* Excluding the PR author's own comments matters: on the two sample repositories **69% to 79% of the comments that would otherwise have counted as "human feedback" were authors replying to reviewers** (n8n 79%, Sentry 69%).

### 5.3 Who is a bot or AI

Decided in this order: the **always-human list** (overrides everything) > a GitHub **Bot account** > a **login pattern** (case-insensitive text such as `[bot]`, `copilot`, `coderabbit`, `sonar`) > human. An AI reviewer that posts through a person's own account **cannot be detected**.

### 5.4 Taxonomy rules

* Proposed from about 300 sampled kept comments; names are short Title Case; each comment is placed in at most one category.
* "Unclear" is reserved and always present.
* Names must be unique (case-insensitive).
* A locked taxonomy cannot be edited, re-discovered or split.
* The classifier sees the **names and descriptions**; a changed description counts as a taxonomy change.

### 5.5 Classification rules

* Only kept comments are classified; each is sent with its code, file path, the comment it replies to, and the PR title.
* The category must be one of the locked names (the model cannot invent one).
* **Confidence below 0.5** files the comment under *Unclear* and keeps the model's guess as the secondary category.
* A **manual correction** (spec 09) will always override the model's label in every report.
* If a batch of 10 comes back incomplete or invalid, the comments are retried one at a time; a comment that still fails is skipped and retried on the next run.

### 5.6 Metric definitions

| Metric | Definition | Reliability label |
|---|---|---|
| Comments analyzed | Kept comments in the selected range and filters. | Exact |
| AI-authored share | Kept comments written by bots/AI divided by all kept comments. | Exact (see detection limit) |
| Time to merge | Merged time minus opened time, for merged PRs only. Median, 90th percentile and mean are available. | Exact |
| Time to close (unmerged) | Closed time minus opened time, for PRs closed without merging. Open PRs are not counted. | Exact |
| **First response** | Opened time to the **earliest comment by a human who is not the PR author**. Bots are ignored because they answer within seconds. | **Approximate** until the project is enriched |
| Review rounds | Number of review submissions by people other than the author, per PR. | Needs enrichment |
| PR size | Additions plus deletions: XS (<10), S (10 to 99), M (100 to 499), L (500 to 999), XL (1,000+). | Needs enrichment |

### 5.7 Costs and the budget cap

* LLM usage is estimated **before** every run and recorded **after** every call. The estimate includes the model's hidden "thinking" tokens, which are billed as output.
* Measured on a real repository (n8n, 757 kept comments): category discovery about **$0.34**, a category split a few cents, a full classification about **$0.42**. A complete first pass is therefore roughly **$1**.
* The cap (default $5 per project) blocks a run whose estimate would exceed it, and also stops a running classification before it overspends.
* Prices in the app are approximate list prices; real invoices come from Google Cloud.

---

## 6. Data, privacy and security

* **Where data lives:** a SQLite file on your machine (`data/app.db`). Nothing is stored in a cloud service by this app.
* **What leaves your machine:**
  * **To GitHub:** only requests for the public repository you chose (and your token, if you added one).
  * **To Google Vertex AI:** for taxonomy discovery and classification, the **text of kept comments, the surrounding code snippet, the file path, the parent comment and the PR title**. Before sending, secrets and emails are removed (API keys, GitHub/Slack tokens, private keys, JWTs, bearer tokens, `password=` style values, email addresses), and bots' hidden markers and "prompt for AI agents" blocks are stripped.
  * Nothing else is sent anywhere, and nothing is ever posted to GitHub.
* **Secrets:** the GitHub token and any uploaded key are encrypted in the database and never returned to the browser. A service-account key referenced by file path stays in the git-ignored `secrets/` folder.
* **People:** reports are at team and category level. The author dropdown is a filter, bots can be ranked, and individual humans are not.
* **Use only on repositories whose content you are allowed to send to a third-party LLM.**
* The app is **single-user and has no login**: run it on your own machine.

---

## 7. Reference results

Two public repositories were imported as test data (anonymous access, newest 300 PRs, about four days of activity each).

| | n8n-io/n8n | getsentry/sentry |
|---|---|---|
| Comments imported | 1,930 | 434 |
| Excluded as noise | 1,173 (61%) | 284 |
| Kept for analysis | **757** | **150** |
| of which from people / from bots | **95** / 662 | 55 / 95 |
| Comments written by bots | 77% | 59% |
| Median time to merge (non-bot PRs) | 10 hours | 1.6 hours |
| GitHub requests used | 34 | 13 |

For n8n the full pipeline ran: 12 categories plus Unclear were proposed and locked, and all 757 comments were classified. The biggest categories were *Correctness and Logic Bugs* (308), *Flawed Test Logic* (111) and *Missing Test Coverage* (67). Bots wrote the large majority of most categories (for example 278 of 308 in Correctness and 109 of 111 in Flawed Test Logic). People wrote most of *Code Quality and Style* (71%) and about half of *Architecture and Design* and *Test Design and Maintainability*, so human reviewers lean toward design and style, while bots find concrete bugs and test gaps.

What this shows: **in modern repositories most review feedback comes from AI reviewers**, and the human signal in a short window is thin (95 comments here).

---

## 8. Known limitations

**Accuracy and data**

* **Classification accuracy has not been measured.** The target is at least 80% agreement with 100 hand-labelled comments; use the Validation page to measure it on your own data (it has not been run on the reference data yet). A quick read of about 25 labels looked right for most, with arguable calls between neighbouring categories.
* **AI reviewers using a person's account are invisible** to bot detection.
* **Short windows give small human samples.** Four days of a busy repo yielded 95 human reviewer comments. A longer history (a GitHub token, or patience with the hourly limit) is advisable before drawing conclusions about how *people* review.
* **First-response time is approximate** without enrichment, and review rounds and PR size are unavailable until you enrich.
* Resolved/unresolved discussion-thread status is not collected.

**Scope**

* Public repositories on GitHub only. No GitLab, Bitbucket or private repos.
* Batch import only (no live webhooks), and read-only: the app never comments on a PR.
* One user, one machine, no accounts.

**Behaviour to be aware of**

* Any taxonomy change relabels **all** comments on the next classification run (about $0.40 for 750 comments).
* Re-running discovery discards manual taxonomy edits.
* The "limit to N comments" option takes the first N by internal order, not a random sample.
* LLM cost figures are estimates; thinking length varies from run to run.
* Model prices are built-in approximations. They can be overridden only through the settings API, not yet in the UI.
* Tested on Windows 11 with Node 24 and Microsoft Edge.

---

## 9. Roadmap

All planned steps are built. Ideas that were deliberately left out: GitHub review-thread status (resolved or not) for a better "was it fixed" signal, a price table editor, partial relabelling after a taxonomy edit, side-by-side version diffs, and a light/dark theme.

---

## 10. Further reading

* [specs/00-overview.md](../specs/00-overview.md): plan, assumptions and conventions.
* `specs/01` to `specs/13`: one file per built step, each ending with **Implementation notes** (decisions, measured results, bugs found and fixed).
* [PRD](../PRD_PR_Feedback_Analyzer.md): the original requirements and acceptance criteria.
