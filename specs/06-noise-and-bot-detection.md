# 06 Noise filter and bot detection

**PRD:** B1, B2, B7 (input), D6 (rules in settings), acceptance #4
**Depends on:** 03 (data), 04 (settings UI)

## Goal
Deterministic (no LLM) pre-processing: mark which comments are substantive and which authors are bots/AI, so the LLM only sees useful comments.

## Tasks
1. **Noise rules engine:** configurable rule set evaluated per comment. Defaults: LGTM / +1 / thanks variants, emoji-only, empty or very short bodies, merge/branch notices, known bot boilerplate (e.g. coverage summaries, stale-bot, dependabot messages), approvals with no body. Rules are regex/keyword based, editable in Settings, with a "test rule against sample" box.
2. **Bot detection:** `author_type = Bot`, login patterns (`[bot]`, `copilot`, `coderabbit`, `sonar`, ...) from settings, plus an allow-list/deny-list override. Output `is_ai_generated` on `comment_analysis` (distinct from LLM classification; this is rule-based).
3. **Filter job** (pipeline step "Filter"): runs over all comments of a project, writes `comment_analysis` rows with `is_substantive` and `is_ai_generated`, idempotent, records which rule matched (for the UI and debugging).
4. **Filter step UI:** summary (N total, N noise, N bot, N substantive), top matched rules, sample of excluded comments with an "include anyway" override.
5. Documented limitation: AI reviewers running under human tokens are not detectable (PRD risk).
6. Tests with a labeled fixture set covering false-positive risks (e.g. a human comment starting with "Thanks, but this will break X" must stay substantive).

## Acceptance criteria
- Filter job is idempotent and fast (SQL/regex only; < 10s for 10k comments).
- Bot detection precision >= 95% on a manual sample from the reference repo (acceptance #4).
- Rules changed in Settings take effect on the next filter run.

## Out of scope
Classification (spec 08).

---

## Implementation notes (built)

**Status:** done. 78 new tests (labeled fixture of real n8n comments, service/idempotency/override tests, pipeline) and a browser run against the imported n8n and Sentry data.

**Code:** `src/server/filter/` (`bots.ts`, `rules.ts`, `service.ts`), job handler `jobs/handlers/filter.ts`, API `GET /api/projects/:id/filter`, `POST .../filter/run`, `GET .../filter/samples`, `POST .../filter/override`, `POST /api/filter/test`; UI `/projects/:id/filter` and the "Noise filter rules" + "Try it" sections in Settings. Migration `0003` adds `comment_analysis.substantive_override`. The Filter step is now real in the pipeline (done when every comment has been filtered; goes back to "ready" when a sync adds new comments).

**How decisions are made**
- **Bot/AI author** (`is_ai_generated`): allow-list (always human) > GitHub account type `Bot` > login pattern (case-insensitive substring) > human. The metrics layer now trusts this decision once the filter has run.
- **Noise** (`is_substantive`, `noise_rule`): built-in rules in order, then the user's regex rules; first match wins and is recorded. Built-ins: empty, emoji/punctuation only, bot status/summary comment, command (`/cla-check`, `recheck`), request addressed to a bot, closing/duplicate notice, merge/branch notice, acknowledgement. Each built-in can be switched off in Settings.
- **Key design choice, taken from the data:** a bot's *inline* code comment is review feedback (cubic's `P1/P2/P3` findings, security-scanner results) and is kept; a bot's *conversation* comment (Codecov tables, CI reports, "I have started the AI code review") is noise. Human acknowledgements are matched only when **every** word is an acknowledgement word, so "Thanks, but this will break X" and "Thanks. I added a unit test..." are kept.
- The filter only writes `is_substantive`, `noise_rule`, `is_ai_generated`. It never touches classification columns, and a user's "include anyway" (`substantive_override`) survives re-runs.

**Measured**
- n8n (300 PRs): 1,930 comments -> 1,067 kept (404 human, 662 bot inline findings), 863 excluded (815 bot status comments). Of 453 human comments, 48 were excluded and the audit found 0 false positives after the fixes below; sentry: 434 -> 266 kept.
- 10,007 comments filtered in ~110 ms (target: < 10 s).
- Bot detection on n8n is by GitHub account type, so precision on the 7 bot accounts seen is 100%; it cannot detect AI reviewers that comment through a person's own token (documented limitation).

**Issues found by auditing real data and fixed (each has a regression test):** `\p{Emoji_Component}` includes the digits 0-9, so "+1" was erased and called emoji-only; shorthand mentions (`@cubic` for `cubic-dev-ai`), "Added in <sha>" and "yes, I'll fix this one" were missed; and the shorthand fix wrongly excluded "@cubic why are you ignoring the huge deletion...?", so a bot mention now counts as a command only when followed by a request verb (review, check, retrigger, ...).

**Not done:** the PRD's "configurable allow-list" is the always-human list; there is no separate deny-list beyond the patterns. Precision of bot detection on a *manual* sample (acceptance #4) was checked on one repo only.

**Addendum (found while building spec 07):** a ninth built-in rule, **"Reply from the PR's author"** (`author-reply`), excludes comments written by the PR's own author, which are answers to reviewers rather than feedback. Without it, 77% of the "human" comments kept by the filter were author replies (n8n 310 of 405; Sentry 114 of 169). Corrected totals after the rule: n8n 1,930 -> 757 kept (95 human reviewers + 662 bot inline findings); Sentry 434 -> 150 kept (55 human + 95 bot). It can be switched off in Settings, and the "Try it" box has a "written by the PR's author" checkbox.
