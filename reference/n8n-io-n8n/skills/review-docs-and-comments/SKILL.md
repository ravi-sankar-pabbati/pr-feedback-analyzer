---
name: review-docs-and-comments
description: Flag documentation that is outdated, incorrect, or inconsistent with code changes.
---

## When to apply
When a pull request modifies code, file paths, or behavior, check if corresponding documentation has been updated to match. This includes READMEs, API documentation, and other markdown files. Also apply when documentation is changed to ensure it does not contradict other documentation or the code's actual behavior.

## What to flag
- A file is moved or deleted, but a link or reference to the old path remains in a documentation file.
- A code change alters behavior, but the documentation describing the old behavior is not updated.
- A change in one documentation file makes it inconsistent with another documentation file that was not updated.
- A fix to an incorrect path or command in one document is incomplete because another document still contains the old, broken reference.
- A list or count in the documentation (e.g., "Two warnings") becomes inaccurate because an item was added or removed.
- API documentation for a parameter or return value does not accurately describe all cases or behaviors.
- A new documentation rule conflicts with other existing requirements or processes.

## What good looks like
When changing code, file structure, or behavior, all relevant documentation (including READMEs, markdown files, and API documentation) is updated to be consistent, complete, and accurate with the changes.

## Example violations

### Example 1 (`packages/@n8n/instance-ai/docs/e2e-tests.md`)
```diff
@@ -255,13 +255,13 @@ volatile request body.
```
Reviewer comment:
> P3: The `cd packages/quality/testing/playwright` update in this section leaves a stale reference right below it: the "See the Playwright README" link at line 354 still points to `../../../testing/playwright/README.md`, which resolves to `packages/testing/playwright/README.md`. This PR moved the playwright package to `packages/quality/testing/playwright` and removed `packages/testing`, so the link is now broken and still references a removed path, contrary to the DEVP-1195 acceptance criterion th...

**Problem:** A documentation file contains a relative link that is now broken because the target file's directory was moved in the same PR.

**Suggested comment:** This link appears to be broken as it points to a path that was moved in this PR. Could you please update the link to point to the new location?

### Example 2 (`.agents/skills/community-pr-readiness-check/SKILL.md`)
```diff
@@ -113,7 +113,7 @@ Run when `AutoReject` is `null`. Full rules for each in `reference/checks.md`:
 
 ## Step 4 — Identify the responsible team
 
-Run `node .github/scripts/owners.mjs` against the changed file list and map the winning GitHub team to a Linear team. Full mapping table, sub-agent fallback procedure, and label rules: see `reference/teams.md`.
+Run `node .github/scripts/owners/owners.mjs` against the changed file list and map the winning GitHub team to a Linear team. Full mapping table, sub-agent fallback procedure, and label rules: see `reference/teams.md`.
```
Reviewer comment:
> P3: The corrected path is right, but the fix is incomplete: `reference/teams.md`, which this line points agents to, still tells them to run `node .github/scripts/owners.mjs` (lines 19 and 27). That script no longer exists at HEAD, so an agent following teams.md hits the same broken command this change was meant to fix. Update both references in `reference/teams.md` to `.github/scripts/owners/owners.mjs`.

**Problem:** A script path was updated in one document, but another document that it refers to still contains the old, incorrect path, making the fix incomplete.

**Suggested comment:** This change correctly updates the script path here, but the documentation file this line points to still contains the old, broken path. Please update the referenced file as well to ensure consistency.

### Example 3 (`.github/WORKFLOWS.md`)
```diff
@@ -1161,40 +1161,27 @@ open the PR there. That PR **must stay a single-parent squash** — the publish
 posts to `#alerts-build` when that gate fails on a PR opened *from* `bundle/2.x` or
```
Reviewer comment:
> P3: The script registry table (line 826) still says `sync-bundle-branch.mjs` "skips while the base is unpublished", which is the exact behavior this PR removed — the script now always fetches and merges the public base and never skips. Update the entry so the table matches the new commit-based behavior.

**Problem:** A script's behavior was changed, but the documentation describing what the script does was not updated to reflect the new behavior.

**Suggested comment:** The documentation describing this script's behavior no longer seems accurate after the changes in this PR. Please update the description to match the new logic.

### Example 4 (`.agents/skills/create-pr/SKILL.md`)
```diff
@@ -159,15 +165,22 @@ chore: Update dependencies to latest versions
 
 The PR title must match this pattern:
 ```
-^(feat|fix|perf|test|docs|refactor|build|ci|chore|revert)(\([a-zA-Z0-9 ]+( Node)?\))?!?: [A-Z].+[^.]$
+^(feat|fix|perf|test|docs|refactor|build|ci|chore)(\((API|core|editor|benchmark|ai-builder|engine|[A-Za-z0-9 .]+ Node)(, (API|core|editor|benchmark|ai-builder|engine|[A-Za-z0-9 .]+ Node))*\))?!?: [A-Z].+[^.]$
```
Reviewer comment:
> P2: Dropping `revert` from the type alternation contradicts the validator behavior documented in this repo: `.agents/skills/community-pr-readiness-check/reference/checks.md` states the accepted types include `revert` (with a dedicated regex `^revert(\(...\))?!?: .+[^.]$` where capitalization is not enforced because the summary is the reverted commit header), and `.github/pull_request_title_conventions.md` documents `revert:` titles. With `revert` gone, an agent creating a revert PR will assign o...

**Problem:** A change to a regex in one documentation file removed a valid type ('revert'), making it contradict other documentation files that still list 'revert' as acceptable.

**Suggested comment:** This change appears to create a contradiction with other documentation files which still list `revert` as a valid type. Please ensure all related documentation is consistent with this change.

### Example 5 (`packages/@n8n/scheduler/README.md`)
```diff
- **Lease.** A claim comes with an expiry (a *lease*). While the lease is valid the
   run belongs to that server. If the server dies, the lease lapses and the recovery
   pass can safely take the run back. Without leases a crashed server would strand
-  its runs forever.
+  its runs forever. While a handler runs, a heartbeat renews its lease every quarter
+  of the lease, but never more often than every five seconds, so a long run keeps
+  its claim while its renewals succeed. A lease of five seconds or less
+  expires before its first renewal, and n8n warns about it at startup.
```
Reviewer comment:
> P3: `n8n warns about it at startup` adds a third operator-visible warning, while the “Two warnings” section still lists only clock skew and dispatch lag. Include the short-lease warning there, or scope the heading explicitly to event-sink warnings.

**Problem:** A code change added a new operator-visible warning, but a section of the README titled "Two warnings" was not updated to include the new, third warning.

**Suggested comment:** This change adds a new warning, but the documentation section that lists the warnings appears to be out of date. Please update the documentation to include the new warning.

## Evidence
Raised 42 times across 26 PRs (7 by people, 35 by AI reviewers). Example: PR #40021, packages/cli/src/modules/instance-ai/eval/mock-handler.ts.

Most repeated patterns:
- Documentation is not updated with code changes: 7 comments across 5 PRs
- Outdated or Contradictory Documentation: 3 comments across 2 PRs
