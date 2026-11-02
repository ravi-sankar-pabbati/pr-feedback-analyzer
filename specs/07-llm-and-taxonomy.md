# 07 LLM layer (Gemini on Vertex AI), taxonomy discovery and editor

**PRD:** B3, D7, D5 (cost primitives), Section 7 (AI), Section 8, NFR reproducibility/privacy; mockup [02-taxonomy-editor.png](../mockups/02-taxonomy-editor.png)
**Depends on:** 02, 04, 06

## Goal
A reusable Vertex AI (Gemini) client with structured output, embeddings, cost tracking, and redaction; then use it for taxonomy discovery and a taxonomy editor where the user locks categories.

## Tasks
1. **`LlmProvider` interface:** `completeJson<T>(prompt, zodSchema, {model})`, `embed(texts[], {taskType})`, token usage in every response. Keep the interface so a fake provider can be used in tests.
2. **Vertex AI implementation:**
   - SDK: `@google/genai` configured for Vertex (`vertexai: true`, `project`, `location`, credentials from the service account). Verify the current recommended SDK before coding; avoid the deprecated `@google-cloud/vertexai` if superseded.
   - Auth: service account JSON from spec 01 settings (path or encrypted upload). The account `vertex-ai-user@rfp-ai-91738.iam.gserviceaccount.com` needs `roles/aiplatform.user` and the Vertex AI API enabled on project `rfp-ai-91738`.
   - Structured output: use `responseMimeType: application/json` with a `responseSchema` derived from the Zod schema, then re-validate with Zod; one repair retry.
   - Models (configurable, verify availability in the chosen region): Flash-class for classification, Pro-class for taxonomy/generation, a Vertex text-embedding model for clustering (spec 10).
   - Retries with backoff for 429/5xx, per-call timeout, concurrency limit to respect Vertex quotas.
   - **Smoke-test endpoint/button in Settings** ("Test LLM connection") that makes one tiny generate call and one embed call and reports the actionable error (permission denied, API not enabled, model not found in region).
3. **Prompt registry:** prompts versioned (`taxonomy-discovery@v1`, etc.); version stored with every result.
4. **Redaction hook:** applied to comment text and diff hunks before sending (keys, tokens, emails). Unit tested. Note for README: text is sent to Google Cloud under the project's data-governance terms.
5. **Cost accounting:** token counting via the SDK's count-tokens or usage metadata; editable price table per model; `estimateCost(callPlan)`; running spend per project; budget cap hook for later specs.
6. **Taxonomy discovery job:** sample substantive comments (stratified by time and PR, ~300 as in the mockup, with diff hunk and parent comment); strong model proposes ~8-12 categories with name, description, and example comment IDs. PRD section 8 list passed as optional hints.
7. **Taxonomy editor UI (D7)**, per mockup:
   - Left list "Proposed from N sampled comments" with each category and its sample count; selected row highlighted; **Unclear** shown in an accent color and not deletable; **+ Add category** button at bottom.
   - Right pane: category name, description, buttons **Merge into**, **Split**, **Delete**; "Sample comments (N)" cards showing author, PR number, file path, confidence, comment text, and a diff-hunk snippet with +/- highlighting; bot authors are visible (e.g. `review-bot[bot]`).
   - Footer: "10 categories, 6 unclear", **Re-run discovery**, **Lock taxonomy** (sets `taxonomy.is_locked`). Step label "Step 3 of 6: Taxonomy" in header.
   - Unlocking warns that existing labels become stale.
8. API: discover, list, mutate taxonomy, lock.

## Acceptance criteria
- The Settings smoke test passes against the real Vertex project with the supplied service account (manual check once credentials are in place).
- Provider can be swapped with a fake in tests without touching callers.
- Taxonomy discovery yields 8-12 sensible categories on the reference repo; user can edit and lock entirely in the UI.
- Redaction test: a comment containing a fake API key never reaches the provider mock.
- Cost estimate for the discovery call is shown before it runs.

## Out of scope
Bulk classification (spec 08). Embedding-based clustering (spec 10).

---

## Implementation notes (built)

**Status:** done and verified live against Vertex AI (project `rfp-ai-91738`, `us-central1`, `gemini-2.5-pro` / `gemini-2.5-flash` / `gemini-embedding-001`). 54 new tests (scripted-fetch provider tests, fake-LLM taxonomy tests) and a browser run of the whole editor on the n8n data.

**Code:** `src/server/llm/` (`vertex.ts` provider, `json-schema.ts`, `pricing.ts`, `redact.ts`, `usage.ts`, `config.ts`, `connection-test.ts`), `src/server/taxonomy/` (`sampling.ts`, `prompts.ts`, `service.ts`), job handler `jobs/handlers/taxonomy.ts`, API under `/api/projects/:id/taxonomy/*` and `POST /api/llm/test`, UI `/projects/:id/taxonomy` plus a working "Test connection" in Settings. Migration `0004` adds `taxonomy_samples`, `llm_calls`, and `is_system` / `position` / `source` on `taxonomy`. The Taxonomy step is real in the pipeline (done when locked).

**Decisions**
- **Plain REST + `google-auth-library`** instead of an SDK, for the same reason as the GitHub client: easy to test with an injected `fetch`, and full control over retries and errors. Structured output uses `responseMimeType: application/json` + a `responseSchema` converted from the Zod schema (Zod 4 writes nullable scalars as `type: [x, "null"]`; the converter rewrites that to `nullable: true`). If Vertex rejects a schema the call retries once without it; invalid output gets one repair turn that shows the model its own reply and the error.
- **Gemini 2.5 Pro always "thinks"**, and thinking tokens are billed as output. A 5-token answer used 472 thinking tokens in the connection probe; a 300-comment discovery used ~24k output tokens. Output limits leave room for it (32k), the estimator adds a thinking allowance, and usage records include it.
- **Cost estimate** (shown and confirmed before any call, and enforced against the budget cap): calibrated on real runs; the latest estimate was $0.30 vs $0.34 actual. Prices are approximate list prices in `pricing.ts`, overridable per model via the `llm.prices` setting (no UI yet). Spend is recorded per call in `llm_calls`.
- **Sampling** is deterministic (seeded), about half people and half bots when both exist, spread across PRs, with each comment's diff hunk and parent comment. Secrets and emails are redacted before anything is sent; bot HTML markers and "Prompt for AI agents" blocks are stripped.
- **Editor:** rename, edit description, add, delete (examples move to Unclear), merge, split (a second model call, run as a job), re-run discovery, lock/unlock. "Unclear" is a reserved system category. Locking needs at least two real categories and freezes all edits.

**Finding that changed spec 06:** the first discovery run put 37% of comments in Unclear, and 99 of those 112 were **replies written by the PR's own author** ("Fixed in abc123: ..."). Across the dataset, **77% of the comments the filter had kept as "human" were author replies** (n8n: 310 of 405). That is not reviewer feedback, so spec 06 gained a built-in rule, "Reply from the PR's author". Corrected n8n numbers: 1,930 comments -> 757 kept = **95 from human reviewers + 662 bot inline findings** (was 1,067 / 405 human). Second discovery run: Unclear fell to 9%.

**Measured on n8n (300 sampled comments):** discovery takes 3-4 minutes (mostly model thinking) and costs about $0.34; a split of a 67-comment category took 77 s. Proposed 10 sensible categories (Correctness and Logic Bugs, Testing, UI and UX, Code Quality and Style, Documentation, API Design and Contracts, Architecture and Design, Security, Build/Config/Dependencies, Performance). Total LLM spend while building this spec: about $0.80 of the $5 cap.

**Bugs found by running against the real thing and fixed:** the job progress bar sat at 0/3 during the long model call because progress updates inside the throttle window were dropped (now a trailing write); raw `<!-- ... -->` and AI-prompt boilerplate cluttered examples and wasted input tokens; the detail pane overflowed its card; transaction handles have no `$client`, which broke delete/merge until the raw statements used the outer connection.

**Not done / caveats:** the price table has no Settings UI. Only one repo's taxonomy has been reviewed by a human; the 80% classification-agreement target belongs to spec 08. Because human reviewer comments are only 95 of 757 in this 4-day n8n window, a longer history (or a GitHub token for a larger import) is advisable before building a human review checklist from it.
