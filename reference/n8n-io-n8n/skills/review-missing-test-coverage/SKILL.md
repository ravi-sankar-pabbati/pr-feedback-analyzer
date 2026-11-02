---
name: review-missing-test-coverage
description: Flag new or modified logic that lacks tests for specific branches, conditions, or cases.
---

## When to apply
This skill applies when new logic is added or existing logic is modified. The reviewer should check if the accompanying tests, if any, fully cover the new code paths, conditional branches, parameter combinations, and distinct use cases introduced by the change.

## What to flag
- A new conditional branch (e.g., `if`, `switch`) is added, but no test case exercises that specific branch.
- A function is modified to handle a new combination of parameters, but the tests do not cover this new scenario.
- A new method is added, but it is mocked in all consuming tests, and no integration or repository-level test verifies its actual implementation.
- Tests for a function are not updated to cover new logical rules, states, or scenarios (e.g., create vs. update, enabled vs. disabled).
- A function or method is called from a new location or in a new context, but the tests do not verify this new invocation path.

## What good looks like
The change includes new or updated tests that specifically exercise the new logic paths, conditions, and edge cases. For example, if a new 'if' branch is added, a test case is added that forces execution down that branch and asserts the outcome. If a function is changed to handle a new state, a test is added for that specific state.

## Example violations

### Example 1 (`packages/cli/src/workflows/workflow-history/workflow-history.service.ts`)
```diff
},
-			relations,
 		});
 		if (!hist) {
 			throw new WorkflowHistoryVersionNotFoundError('');
 		}
+
+		if (settings?.includePublishHistory ?? true) {
```
Reviewer comment:
> P2: Custom agent: **Backend**
>
> This new `getVersion` loading path has no test covering either the default `includePublishHistory` behavior or the `false` branch. Add service tests that assert `findByVersion` is called by default and skipped when history is excluded.

**Problem:** A new conditional option `includePublishHistory` was added to a service method, but no tests were added to cover either the `true` or `false` branches of this new logic.

**Suggested comment:** The new `includePublishHistory` option in `getVersion` is not covered by tests. Please add service tests to verify the behavior for both when the option is enabled and when it is disabled.

### Example 2 (`packages/@n8n/backend-services/src/services/cache/cache.service.ts`)
```diff
@@ -201,7 +206,7 @@ export class CacheService extends TypedEmitter<CacheEvents> {
 			this.emit('metrics.cache.update');
 
 			const refreshValue = await refreshFn(key);
-			await this.set(key, refreshValue);
+			await this.set(key, refreshValue, ttl);
```
Reviewer comment:
> P2: Custom agent: **Backend**
>
> `get()` now forwards a caller-supplied TTL when `refreshFn` repopulates a miss, but the cache tests cover only direct `set` TTLs and refreshes without TTLs. Add a test that calls `get(..., { refreshFn, ttl })` and verifies the refreshed entry expires for both memory and Redis backends.

**Problem:** The `get` method in the cache service was updated to pass a `ttl` during a cache refresh, but the existing tests don't cover the case where `refreshFn` and `ttl` are used together.

**Suggested comment:** The cache service tests do not seem to cover the new path where `get()` is called with both a `refreshFn` and a `ttl`. Please add a test case that verifies a refreshed entry correctly expires when a TTL is provided.

### Example 3 (`packages/@n8n/db/src/repositories/workflow-publish-history.repository.ts`)
```diff
.getMany();
 	}
 
+	/**
+	 * The newest publish or unpublish per workflow that still names its user, keyed by
+	 * workflow id. Workflows without one are absent from the result.
+	 */
+	async findLatestAttributedByWorkflowIds(
```
Reviewer comment:
> P2: Custom agent: **Backend**
>
> `findLatestAttributedByWorkflowIds` adds the critical publish-history selection logic without a test. The owner-suggestion unit test mocks this method, so add a repository test that verifies newest-per-workflow selection and null-user exclusion.

**Problem:** A new repository method, `findLatestAttributedByWorkflowIds`, was added, but its implementation is not tested because it is mocked in the unit tests that call it.

**Suggested comment:** The new `findLatestAttributedByWorkflowIds` method contains important selection logic but lacks a dedicated repository test. Since it's mocked in other tests, please add a test to verify its implementation directly.

### Example 4 (`packages/@n8n/instance-ai/evaluations/discovery/__tests__/grade-resolve.test.ts`)
```diff
+	route: 'clarify',
+	steer,
+	rule: 6,
+	evidence: 'ask-user',
+});
+
+describe('resolveTrial', () => {
+	it('looks past data-table schema setup to the build that follows', () => {
```
Reviewer comment:
> P2: This file is the only test for resolveTrial, yet it never exercises rule 1 (build-agent → agent), rule 3 (create-tasks → multi), rule 6 (ask-user → clarify), the executionIntent:'one-off' branch of rule 2, or the empty-finalText `none` resolution. Since ask-user and one-off routing are core v2 behavior, add the missing cases so a regression in those branches is caught.

**Problem:** The tests for the `resolveTrial` function are incomplete and do not cover several core routing rules and scenarios that were part of the feature's requirements.

**Suggested comment:** The tests for `resolveTrial` appear to be missing coverage for several core routing rules, such as 'build-agent' to 'agent' and 'ask-user' to 'clarify'. Please add test cases for these missing scenarios to prevent regressions.

## Evidence
Raised 67 times across 35 PRs (2 by people, 65 by AI reviewers). Example: PR #40118, packages/@n8n/agents/src/runtime/__tests__/agent-runtime.test.ts.

Most repeated patterns:
- New code paths and edge cases lack test coverage: 7 comments across 3 PRs
- Missing Test Coverage for New or Modified Code: 6 comments across 6 PRs
- Missing tests for repository and service layer logic: 5 comments across 4 PRs
