# 09 Comment explorer and manual correction

**PRD:** D9, D10, D15
**Depends on:** 08

## Goal
Let users inspect any comment with full context and correct its category.

## Tasks
1. **Explorer page:** server-side paginated TanStack table (500-PR datasets can hold thousands of comments). Columns: PR, author, human/bot, date, path, category, severity, confidence, snippet. Full-text search (SQLite FTS5 on comment body), filters (category, author type, severity, confidence range, path prefix, date, "unclear only", "corrected only").
2. **Detail drawer:** full comment, diff hunk viewer with syntax highlighting, parent/reply thread, LLM summary, link to the comment on GitHub (constructed from repo + comment type/id).
3. **Manual correction (D10):** dropdown of locked categories; writes `manual_labels`; overrides LLM label everywhere via the shared helper from spec 08; undo/clear correction.
4. Bulk reassign for selected rows (stretch).
5. Emit a count of corrections used by the validation view (spec 13).
6. Tests: filter query builder, FTS search, correction override reflected in dashboard counts.

## Acceptance criteria
- Search and filter over ~5k comments respond in < 500 ms.
- A correction immediately changes counts on the Dashboard after refresh.
- Link-to-GitHub opens the right comment.

## Out of scope
Validation sampling UI (spec 13).

---

## Implementation notes (built)

**Status:** done; 17 new tests (258 total) plus a browser run on the n8n data.

**Code:** `src/server/explorer/service.ts` (filters, FTS query builder, `listComments`, `getCommentDetail`, `setManualLabels`, `correctionStats`), API `GET /api/projects/:id/comments`, `GET .../comments/:cid`, `POST .../comments/label`, UI `/projects/:id/explorer` and `components/comment-drawer.tsx`. Migration `0006_comments_fts.sql` adds an external-content FTS5 table `comments_fts` kept in sync by insert/update/delete triggers (rebuilt once from existing rows).

**How it works**
- The list reuses the dashboard's `commentWhere`, so Explorer totals equal Dashboard counts for the same filters; excluded (noise) comments are not listed. Extra filters: FTS text, human/bot, severity, confidence range, "Unclear only", "Corrected only".
- Search input is turned into quoted prefix terms (`"foo"* "bar"*`, all must match), so punctuation or FTS operators typed by a user cannot cause a syntax error. A query with no searchable characters matches nothing.
- Sorting puts NULLs last and tie-breaks on id so pages are stable. Measured on 757 comments: every query 15-50 ms through the API.
- Corrections go to `manual_labels` (one per comment, case-insensitive match to a taxonomy name, must exist in the project's taxonomy including Unclear). Bulk relabel and clear are the same endpoint (`category: null` clears). Because every metric reads `COALESCE(manual, model)`, counts update at once; verified live (Unclear 5 -> 6 -> 5 after undo).
- Taxonomy rename/merge/delete now carries corrections along (delete moves them to Unclear), so a correction can never name a category that no longer exists. Re-discover and split are not covered.
- `correctionStats` (corrected, changed-from-model, agreed) is returned with the list and is the input for the spec 13 validation view. Note it only counts comments a person touched, so it is a sample of what the user chose to look at, not a random sample.
- GitHub link: the stored `html_url`, else built from the PR page and the anchor for the comment type.

**Not done:** syntax highlighting inside the code (only diff +/- colouring); excluded comments are not browsable here (use the Filter page); filters are not kept in the URL.
