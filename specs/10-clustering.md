# 10 Clustering and repeated-mistakes view

**PRD:** B6, D11, Section 7 (clustering), acceptance #5, risk on TS clustering maturity
**Depends on:** 08

## Goal
Find recurring feedback patterns within each category and present them with evidence.

## Tasks
1. **Embeddings (decided: Vertex AI):** use the `embed()` from spec 07 with a Vertex embedding model and a clustering-oriented task type; batch requests within the per-request input limit. Store vectors in `comment_embeddings(comment_id, model, vector BLOB)`; cache by model so re-runs don't re-embed.
2. **Clustering algorithm (TS):** per category, cosine similarity over embeddings of the LLM `summary` (fallback to body); agglomerative / threshold-based grouping with tunable threshold; min cluster size and min distinct PR count `N` configurable (B6).
3. **Cluster labeling:** strong model names each cluster and picks a representative comment, using a few members as input; store in a `clusters` table (`id, project_id, category, title, description, representative_comment_id, occurrence_count, pr_count`), set `comment_analysis.cluster_id`.
4. **Breakdowns:** per cluster by file path/module (directory depth configurable) and by author (author view is opt-in per assumption 6), plus affected PRs.
5. **Cluster job** with progress and cost estimate (D5); idempotent re-run replaces clusters for the project.
6. **Fallback path:** LLM-assisted grouping if embedding quality is poor on the reference repo (time-boxed; decide after evaluating on real data).
7. **Repeated mistakes view (D11):** cluster list sorted by occurrences/PR count, representative comment, affected files/PRs, drill-down to examples (links into the explorer). Fill the Dashboard "top repeated mistakes" widget.
8. Tests: clustering with synthetic vectors (known groups), min-PR-count filter, idempotency.

## Acceptance criteria
- At least 5 clusters identified on the reference repo and validated as real by a reviewer (acceptance #5).
- Re-running does not duplicate clusters.
- Cluster pages show correct occurrence counts that match SQL.

## Out of scope
Using clusters in generated artifacts (spec 11).

---

## Implementation notes (built)

**Status:** done and run on the n8n data: 47 repeated mistakes covering 264 of 752 labelled comments; reading the titles, the largest groups are real (for example "Credential persistence not disabled in GitHub Actions", 12 comments in 4 PRs; "Incorrect or incomplete Oxlint configuration", 10 in 8; "Concurrency and state bugs in job processing"). 17 new tests (275 total, plus one updated pipeline test).

**Code:** `src/server/cluster/` (`algorithm.ts` pure vector maths, `service.ts` embeddings/grouping/naming/run/estimate, `queries.ts` read side, `prompts.ts`), job handler `jobs/handlers/cluster.ts`, API `GET .../cluster`, `GET .../cluster/estimate`, `POST .../cluster/run`, `GET .../clusters`, `GET .../clusters/:kid`; UI `/projects/:id/cluster`; Explorer accepts `?cluster=ID`. Migration `0007` adds `comment_embeddings` (Float32 BLOB, 768 dims, keyed by comment with a text hash) and `clusters`. Cluster is a real pipeline step (done when a run finished and no label changed since).

**Decisions made from real data**
- **Raw cosine does not work.** `gemini-embedding-001` vectors of short English review summaries are all alike: at cosine 0.8 the largest category collapsed into one group of 287 comments; at 0.9 only 61 comments were grouped. Subtracting the mean vector of all comments first (`center`) removes the shared component and gives usable groups; the "similarity" setting is measured after that step (range 0.2-0.95, default 0.4: 47 groups / 264 comments; 0.3 gave 75 / 494, 0.5 gave 29 / 139).
- Grouping is a threshold/centroid pass with refinement (O(n x groups)), run per category on the label in effect (manual corrections count; Unclear is skipped).
- Embedded text is the model's summary (fallback: cleaned body). Embedding calls run 24 in parallel (about 2 s each, measured); 752 comments take about a minute (a first version at 6 in parallel took 10).
- Naming uses the strong model, 5 groups per call; if a call fails the group keeps the most typical comment as its title. Measured naming cost about $0.016 per call, $0.16 for the 47 groups; the estimate was recalibrated (first guess was 4x too high).
- Counts shown for a group are computed from its members' current rows, so they equal what the Explorer lists for `?cluster=ID`. Author names are only returned when `authors=true` is requested (the UI checkbox).

**Not done / caveats:** the LLM-assisted grouping fallback (not needed: embeddings with centering were good enough); a few near-duplicate titles within a category (for example two "Missing test coverage" groups) that a merge step could combine; many groups in the n8n data are AI-bot duplicates posted on several lines, so "occurrences" partly counts repeated bot posts; a re-run is not partial (it renames every group); manual corrections after a run do not move a comment between groups until the next run.
