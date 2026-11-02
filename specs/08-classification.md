# 08 Classification and cost control

**PRD:** B4, B5, B9, B10, D5, acceptance #3 and #7, risks on context and cost
**Depends on:** 07

## Goal
Classify every substantive comment against the locked taxonomy, cheaply, cacheably, and under a budget cap.

## Tasks
1. **Classification prompt** (`classify@v1`): input is comment body, diff hunk, file path, parent comment (if reply), PR title; output Zod-validated JSON `{category, secondary_category?, severity, is_actionable, summary, confidence}`. Category must be one of the locked names or `unclear`; confidence below a threshold maps to `unclear` reviews for spot-check.
2. **Batching:** several comments per call where context allows; per-comment fallback when a batch response fails validation.
3. **Cache (B9):** skip comments that already have an analysis row with the same `prompt_version` + `model` + taxonomy version; only new/changed comments are classified on re-run. Taxonomy changes invalidate affected rows.
4. **Dry-run / cost dialog (D5):** before starting, show comment count, estimated calls, tokens, and cost; require confirmation; block if the estimate exceeds the budget cap; allow adjusting scope.
5. **Classify job:** progress, checkpoint per batch, enforces budget cap mid-run (pause with a clear message when the cap is hit), skips and logs individual failures.
6. **Manual-label precedence:** at read time, `manual_labels` overrides `comment_analysis.category` (a shared view/query helper used by all reports).
7. **Spot-check export (B10):** CSV of a random sample with comment text, hunk, label, confidence, GitHub link.
8. Wire category data into the spec 05 Dashboard (counts, human vs AI per category, trends); this replaces the empty states.
9. Tests with a fake provider: cache hits, invalid JSON repair, budget cap pause, taxonomy-change invalidation.

## Acceptance criteria
- Re-running classification with no new comments makes zero LLM calls.
- Budget cap stops the job and the UI explains why and how to continue.
- Dashboard category charts populate and match SQL counts.
- Agreement with a 100-comment human-labeled sample >= 80% (measured via spec 13 tooling; record the result).
- 500-PR repo end-to-end cost stays under the configured cap (acceptance #7).

## Out of scope
Correction UI (spec 09), clustering (spec 10).

---

## Implementation notes (built)

**Status:** done and run for real on the n8n data (757 comments, `gemini-2.5-flash`). 23 new tests with a fake provider (cache hits, invalidation, per-comment fallback, budget stop and resume, CSV) plus a browser run.

**Code:** `src/server/classify/` (`prompts.ts`, `service.ts`), job handler `jobs/handlers/classify.ts`, API `GET /api/projects/:id/classify`, `GET .../classify/estimate`, `POST .../classify/run`, `GET .../classify/export`; UI `/projects/:id/classify`. Migration `0005` adds `comment_analysis.taxonomy_hash`. Classify is a real pipeline step (done when every kept comment has a current label).

**How it works**
- Comments are sent 10 per call, 4 calls in flight, with the diff hunk, file path, parent comment and PR title. The output schema makes `category` and `secondaryCategory` an **enum of the locked category names**, so the model cannot invent categories. A batch that misses items, or fails validation, is retried one comment at a time; a comment that still fails is skipped and logged (the job continues, the comment stays pending for the next run). Auth/permission/model errors abort immediately instead of retrying every comment.
- **Cache:** a label is current only if its `model`, `prompt_version` and `taxonomy_hash` all match. Editing the taxonomy, switching the bulk model or bumping the prompt makes every label stale (shown as "stale" in the UI) and the next run redoes them. A re-run with nothing new makes **zero LLM calls** (verified live).
- **Cost control:** estimate and confirmation before every run, an optional "limit to the first N comments" for cheap trials, and a **mid-run budget stop**: before each wave of batches it checks that the wave fits under the cap; if not, the job pauses (user pause, no auto-resume) with "Stopped at the budget cap ... raise the cap, then Resume". Saved labels are kept. Spend is recorded per call.
- **Low confidence:** below 0.5 the label is filed under Unclear and the model's guess is kept as `secondary_category`. A manual label (spec 09) overrides the model everywhere through the shared `COALESCE(manual, model)` expression the metrics already use.
- **Spot-check CSV:** a seeded random sample, or the least-confident labels first, with the comment, code, label, summary, GitHub link and a blank `your_category` column to fill in.

**Live result (n8n, 757 kept comments):** 757 labelled, 0 failures, about 3.5 minutes per full run, classification spend $0.42 per full run (the estimate after recalibration was $0.40). The Dashboard's category chart and counts match SQL exactly. Distribution (final, classify@v2): Correctness and Logic Bugs 308, Flawed Test Logic 111, Missing Test Coverage 67, Docs and Comments 42, Architecture and Design 42, API Design and Contracts 42, Security 37, Build, Config, and Dependencies 36, UI and UX 33, Code Quality and Style 17, Test Design and Maintainability 9, Test Environment and State 8, Unclear 5.

**Issue found by looking at the data, fixed:** with `classify@v1` the model reported confidence **1.0 for 743 of 757 labels**, which made the low-confidence safeguard and the "least confident" export useless. `classify@v2` adds calibration guidance (0.9-1.0 only when exactly one category fits; 0.6-0.8 with a reasonable alternative and a secondary category; below 0.5 when guessing). Result: 0.6 (2), 0.7 (4), 0.8 (226), 0.9 (486), 1.0 (39); humans average 0.85 vs bots 0.89. This was also a live test of cache invalidation (bumping the version marked all 757 stale and the next run refreshed them). The spot-check export now also breaks confidence ties by "has a secondary category".

**Accuracy is NOT yet measured.** The acceptance target (>= 80% agreement with 100 human-labelled comments) needs a person to label a sample; the CSV export exists for that and the agreement view is spec 13. An informal read of ~25 random labels looked right for most, with some arguable calls between neighbouring categories (for example Architecture vs Correctness). Treat the distribution as a good first cut, not a verified one. Also note this dataset is 87% bot-authored: only 95 of 757 labelled comments are from human reviewers.

**Not done:** the "limit to N comments" is the first N by id, not a random sample; per-category reclassification of only the changed categories after a taxonomy edit (any taxonomy change relabels everything).
