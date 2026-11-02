# 12 Artifacts view and downloads

**PRD:** C7, D13, D15; mockup 4
**Depends on:** 11

## Goal
Browse, edit, preview, regenerate, and download generated artifacts in the UI.

## Tasks
1. **Artifacts page** (per [04-artifacts.png](../mockups/04-artifacts.png)): left sidebar with "Reports" (Summary report, Review checklist), "Skill files (N)" list with the first ~5 shown and "N more" expander, and **Download all (ZIP)** at the bottom. Main pane: file name heading, toolbar **Edit / Preview / Regenerate / Download**, monospace Markdown editor (Edit) or rendered view (Preview), footer "Generated from N real comments and diff hunks" with an "Edited, not yet saved" indicator. Saves to `artifacts` table with `edited_at`. (Edit/Preview toggle replaces the split view.)
2. **Regenerate per artifact (D13):** confirmation showing cost estimate and a warning when the artifact has manual edits (offer keep-both / replace); version history list with restore.
3. **Validation feedback:** show schema validation status for skills (C5) with inline errors.
4. **Downloads:** single file, and ZIP of everything (skills folder layout + `CHECKLIST.md` + report).
5. **Generate step** entry point from the pipeline stepper, with progress via the job panel.
6. Empty/loading/error states; unsaved-changes guard.
7. Tests: save/restore versions, download content equals stored content, ZIP structure.

## Acceptance criteria
- A user can generate, edit, regenerate one category, and download the ZIP entirely from the UI (acceptance #8).
- Edits are never lost silently by regeneration.

## Out of scope
Rating UI for skill usability (spec 13).

---

## Implementation notes (built)

**Status:** done and exercised in a browser on the n8n files: edit, template validation, save, history, view an old version, restore, regenerate one file with a live job, download. 5 new tests (301 total).

**Code:** page `src/app/projects/[id]/artifacts/page.tsx`, `components/markdown.tsx` (react-markdown + remark-gfm; raw HTML is not rendered), `server/artifacts/skill-validate.ts` (the validator, dependency-free so the editor runs exactly the server's rules), service `saveEdit` and `restoreVersion`, API `PUT /api/projects/:id/artifacts/:aid` (body `{content, baseVersion}`) and `POST .../artifacts/:aid/restore`. The version rows are the stored history (spec 11's append-only table); `GET .../artifacts/:aid` returns any version with the version list. New dependencies: `react-markdown`, `remark-gfm`.

**Behaviour**
- Layout follows the mockup: sidebar with Reports, "Skill files (N)" (first 5, then "N more"), Download all (ZIP); main pane with file heading, Edit / Preview / Regenerate / Download (+ History) and the footer "Generated from N real comments and diff hunks" with the "Edited, not yet saved" indicator. Edit/Preview is a toggle, not a split view.
- Saving writes a new `edited` version. `baseVersion` makes a stale save fail with 409 (a regeneration or another save landed first) rather than overwrite unseen content. Empty or oversized (500k chars) content is refused. A hand edit that breaks the skill template is still saved but flagged (dot in the sidebar and a list of problems), never blocked.
- Regenerate runs the existing generate job for one file with `overwriteEdited: true`: the new version becomes current and the edit stays in History ("keep both" is the history itself; there is no separate keep-both copy). The dialog shows the estimate, the edited-file warning and the unsaved-changes warning. Progress shows as a banner and the file refreshes when the job ends.
- Unsaved-changes guard: confirm when switching files or restoring, and the browser's leave-page prompt.
- Empty and error states: nothing generated yet (links to Generate), loading, and retry on load errors.

**Not done:** side-by-side diff between versions (versions are viewed one at a time); a "keep both as separate files" option; the Markdown preview shows diff code blocks without +/- colouring.
