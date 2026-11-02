---
name: review-test-design-and-maintainability
description: Extract duplicated test logic like setup, stubs, and assertions into shared helper functions.
---

## When to apply
Apply this skill when reviewing changes that add or significantly modify test files, especially when multiple new test cases are added in the same file or suite.

## What to flag
- Multiple `test` or `it` blocks contain identical or near-identical setup code, such as mock implementations or data fixtures.
- Multiple tests share the same assertion logic but test slightly different call sites.
- A test defines a local stub component or mock function when a shared version already exists in a test utility file.
- A new test is added that duplicates the coverage of an existing test case, using the same setup and assertions.
- A test case is written for a very specific scenario (e.g., a single scope type) when it could be generalized to cover a broader category.
- A single test contains complex conditional logic to check different outcomes, which could be split into separate, clearer tests for each scenario.

## What good looks like
Shared test logic, such as complex setup, stubbing, or common assertions, is extracted into a helper function that is called by multiple tests. Existing shared stubs from utility files are imported and used instead of creating local, single-use versions. Each test case covers a single, clear, and distinct scenario.

## Example violations

### Example 1 (`packages/frontend/editor-ui/src/features/agents/__tests__/useAgentChatStream.test.ts`)
```diff
@@ -211,7 +211,11 @@ afterEach(() => {
```
Reviewer comment:
> P3: The new budget-stop tests repeat the same ~25-line fixture verbatim: the `getTestChatMessagesMock.mockResolvedValue({ messages: [user-1, assistant-1], ... })` history, the `text-delta`/`finish`/`done` events, `makeSseResponse`, `buildHook(undefined, { budgetCards: true })`, and `sendMessage`+`flushPromises` are identical in "keeps the budget stop card after history replaces", "does not reinsert a budget stop card", and "keeps the budget stop card when a trailing push refresh", with partial c...

**Problem:** Multiple new tests repeat the same large block of setup code for creating test data and mocking service responses.

**Suggested comment:** These tests repeat the same setup logic for creating message history and mocking events. Please extract this common setup into a shared helper function to reduce duplication.

### Example 2 (`packages/cli/src/services/__tests__/credentials-finder.service.test.ts`)
```diff
-		test('should return false for multiple scopes including credential:connect', () => {
-			const result = credentialsFinderService.hasGlobalConnectAccess([
-				'credential:connect',
-				'credential:read',
-			]);
-
-			expect(result).toBe(false);
+	it('loads access roles through the repository callback', async () => {
```
Reviewer comment:
> P3: The two new tests are near-verbatim copies: same findRolesForAccessCheck stub, same rolesWithScope implementation, same toHaveBeenCalledTimes(2) assertion, differing only in the service call. Extract the shared stub/assertion into a helper used by both (getCredentialIdsByUserAndRole and findCredentialsForUser are different call sites, so both are worth keeping), and move the top-level test into the findCredentialsForUser describe. As written, any change to the callback-wiring contract must b...

**Problem:** Two new tests are almost identical, sharing the same stub implementation and assertion logic, only differing in the service method being called.

**Suggested comment:** These two tests are near-verbatim copies, with the same stub implementation and assertions. Could you extract the shared logic into a helper function that is used by both tests?

### Example 3 (`packages/frontend/editor-ui/src/features/agents/__tests__/AgentBudgetModals.test.ts`)
```diff
+				return `${options?.interpolate?.percent}% of budget`;
+			}
+			return key;
+		},
+	}),
+}));
+
+const AgentModalStub = defineComponent({
```
Reviewer comment:
> P3: Reuses a second, reduced copy of the AgentModal stub instead of the suite-shared `AgentModalTestStub` from `__tests__/utils/AgentModalTestStub.ts`, which AgentDescriptionModal, AgentSkillModal, AgentTaskModal and other modal tests all import (e.g. `import { AgentModalTestStub } from './utils/AgentModalTestStub'`, registered as `AgentModal`). This local `defineComponent` variant handles only `open`/`title`/`size` and lacks the shared stub's slot structure, attrs handling and emits, so when th...

**Problem:** The test defines a new local stub for a component, instead of importing and using an existing, more complete shared stub from a test utility file.

**Suggested comment:** This test defines a local stub instead of using the shared `AgentModalTestStub` from the test utilities. Please import and use the shared stub to avoid code duplication and potential drift between tests.

### Example 4 (`packages/cli/test/integration/scheduling/executor-repository.test.ts`)
```diff
+					const row = await reload(task.id);
+					if (renewed) {
+						expect(reclaimed).toBe(0);
+						expect(row.status).toBe('running');
+						expect(row.leaseEpoch).toBe(1);
+						const dbNow = await taskRepository.readDbTime();
+						expect(row.leaseExpiresAt!.getTime()).toBeGreaterThan(dbNow.getTime());
+					} else {
```
Reviewer comment:
> NIT: I think we will always run the `renewed` branch in case of sqlite.
>
> Maybe we can split this in two tests:
> - reclaim then renew
> - renew then reclaim

**Problem:** A single test case uses conditional logic to assert different outcomes, but one branch may not be reliably executed. It would be clearer to have separate tests for each scenario.

**Suggested comment:** This test covers multiple scenarios with conditional logic. It might be clearer and more reliable to split this into two separate tests, one for the 'reclaim then renew' case and another for the 'renew then reclaim' case.

### Example 5 (`packages/cli/src/services/__tests__/public-api-key.service.integration.test.ts`)
```diff
@@ -70,6 +70,24 @@ describe('PublicApiKeyService', () => {
 				false,
 			);
 		});
+
+		it('should keep the variable scopes a member may hold', async () => {
```
Reviewer comment:
> I think this is a good test case to have but it can be generalised away from only variables to all member scopes.
>
> ```typescript
> it('should keep every scope a member may hold', async () => {
>   const adminUser = await createAdminWithApiKey({
>   	scopes: [...MEMBER_API_KEY_SCOPES, 'user:create'],
>   });
>   const apiKeyId = adminUser.apiKeys[0].id;
>
>   await publicApiKeyService.removeOwnerOnlyScopesFromApiKeys(adminUser);
>
>   const apiKeyOnDb = await apiKeyRepository.findOneByOrFail({ id: apiKeyId }...

**Problem:** A test case is written to verify behavior for a specific subset of items ('variables') when it could be generalized to cover all possible items ('member scopes').

**Suggested comment:** This test case seems specific to 'variable scopes'. Could it be generalized to cover all member scopes to make the test more robust and avoid needing similar tests for other scope types?

## Evidence
Raised 9 times across 6 PRs (4 by people, 5 by AI reviewers). Example: PR #40066, packages/cli/src/services/__tests__/credentials-finder.service.test.ts.

Most repeated patterns:
- Duplicated Test Code and Poor Test Structure: 5 comments across 4 PRs
