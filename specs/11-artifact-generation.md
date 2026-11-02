# 11 Artifact generation

**PRD:** C1-C5, Section 7 (strong model for generation), acceptance #6, risk on generic skills
**Depends on:** 08, 10

## Goal
Generate per-category `SKILL.md` files, a ranked human checklist, and a summary report, all grounded in real examples.

## Tasks
1. **Evidence selector:** per category choose top-N examples (by cluster size, severity, confidence; diverse across PRs/authors), include diff hunks, **anonymize** (strip author names, PR links optional, redaction hook from spec 07).
2. **Skill template + schema (C5):** Zod schema for skill content. Sections, matching the [artifacts mockup](../mockups/04-artifacts.png): frontmatter (`name: review-<slug>`, one-line `description`), `## When to apply`, `## What to flag` (bullets), `## What good looks like`, plus example violations, suggested comment wording, and an `## Evidence` section computed from SQL ("Raised 214 times across 62 PRs. Example: PR #1482, src/payments/charge.ts"). Output path `skills/review-<category-slug>/SKILL.md`. Validator rejects missing sections; one repair retry. Store "generated from N real comments and diff hunks" metadata for the UI footer.
3. **Skill generation prompt** (`skill@v1`) using strong model with the evidence; instruct to avoid generic advice and cite only provided examples (C2).
4. **Checklist generator (C3):** ranked by frequency; each item has category, plain-language check, and evidence line ("flagged 38 times across 14 PRs") computed from SQL, not by the LLM, so numbers are exact. LLM only writes the check wording.
5. **Summary report (C4):** Markdown assembled from SQL metrics (spec 05) and cluster data; LLM may write a short narrative only.
6. **CSV exports (C6, could):** report tables.
7. **Generate job** with cost estimate (D5), per-artifact progress, per-category regeneration entry point, and versioning: store generated artifacts in an `artifacts` table (`project_id, kind, slug, content, source, generated_at, edited_at, prompt_version`), preserving user edits (regeneration creates a new version rather than silently overwriting).
8. **ZIP builder** for single-download of all artifacts (C7).
9. Tests: schema validation, anonymization, checklist numbers match SQL, ZIP layout.

## Acceptance criteria
- Generates a skill per locked category (excluding `unclear`), a `CHECKLIST.md`, and a report on the reference repo.
- Skills contain real, anonymized examples from the data.
- >= 70% of skills rated "usable with minor edits" by 2+ reviewers (acceptance #6; measured in spec 13).

## Out of scope
Editing/preview UI (spec 12).

---

## Implementation notes (built)

**Status:** done and run on the n8n data: 12 skills, the checklist and the report, about $0.47-0.51 and 2.5-3.5 minutes per full run (estimate $0.59). 21 new tests (296 total).

**Code:** `src/server/artifacts/` (`evidence.ts` selection, anonymization and exact SQL facts; `skill.ts` prompt `skill@v1`, Zod schema, renderer and validator; `documents.ts` checklist, report and CSV; `service.ts` storage, estimate, run, ZIP, job), handler `jobs/handlers/generate.ts`, API `GET .../generate`, `GET .../generate/estimate`, `POST .../generate/run`, `GET .../artifacts`, `GET .../artifacts/:aid`, `GET .../artifacts/:aid/download`, `GET .../artifacts/zip`; UI `/projects/:id/generate` (run, progress, read, download; the full viewer/editor is spec 12). Migration `0008` adds the append-only `artifacts` table (every save is a new `version`). Dependency added: `fflate` (ZIP).

**Design**
- The model never writes numbers, quotes or code: `renderSkill` builds the file from a fixed template, filling prose from the model and the Evidence section, counts, quoted comments and diff hunks from SQL. The model picks examples by id; the schema rejects ids it was not given (the provider's repair pass retries once).
- Evidence (12 per category) comes from the repeated-mistake groups, most typical first, then diversified across PRs; identical summaries count once. Comment text is anonymized (secrets, emails, `@handles`, profile links) and bot HTML such as "fix" buttons and "Addressed in <commit>" lines is stripped (`plainReviewText`; the first real run showed raw bot HTML in the quotes).
- Skills use the strong model, three at a time; the checklist and the report summary use the bulk model with thinking off. The checklist is built from the repeated-mistake groups (top 25); if wording fails, titles are used. A failing skill does not stop the others; budget and credential errors do.
- Edits are protected: a full run skips files whose current version is `edited`; `overwriteEdited` or a single-file run creates a new version and leaves the edit in history.
- `validateSkillMarkdown` checks frontmatter and the five required sections (also usable for hand edits in spec 12).
- Pipeline: Generate unlocks when Cluster is done and is done once files exist. Cluster "done" is now judged from the groups' own timestamps (no dependency on the jobs table).

**Observed quality / caveats:** skills read as specific and grounded (for example the Security skill is about `persist-credentials: false` in workflows and unvalidated OAuth token URLs). The model's "Problem" sentence can over-claim about a hunk (it sees only the last 8 lines), so treat skills as drafts to review. A minimum of 3 comments per category skips tiny categories. The 70% "usable with minor edits" acceptance needs reviewers (spec 13).
