---
name: review-flawed-test-logic
description: Flag tests with flawed logic or missing assertions that could allow regressions to pass.
---

## When to apply
Apply this skill when reviewing changes in test files (e.g., `*.test.ts`, `*.spec.ts`). Focus on new or modified tests to ensure their logic is sound and they effectively verify the intended behavior.

## What to flag
- A test uses `toMatchObject` but fails to assert that certain properties should *not* be present on the result.
- A test asserts a primary outcome (e.g., a process completes) but misses an assertion for a critical side effect (e.g., a job was not cancelled).
- A test for a success path is missing a `not.toHaveBeenCalled()` assertion for a corresponding failure or cleanup function.
- A test sets up a mock to trigger a specific code path, but never asserts that the function using that mock was actually called.
- A mock or service is registered in a test's setup but is never used in the test body or asserted against.
- A mock is cleared (`mockClear()`) immediately before an assertion like `not.toHaveBeenCalled()` on that same mock.
- A test for a race condition uses `Promise.all` without additional synchronization, which may not reliably reproduce the concurrent state it intends to test.

## What good looks like
A correct test includes specific assertions to verify all aspects of the expected behavior, including side effects. For example, it asserts not only that a function was called, but also that a cleanup function was *not* called. When testing specific code paths, it asserts that the entry point to that path was actually executed. Unused mocks are removed.

## Example violations

### Example 1 (`packages/cli/test/integration/inbound-auth-core/authentication.service.integration.test.ts`)
```diff
+		it('accepts a token signed for the resource and returns the stored source', async () => {
+			const row = seeded[managedBy];
+
+			const result = await service.authenticate(extracted(await sign(row.issuer)));
+
+			expect(result).toMatchObject({
+				ok: true,
+				value: { source: { id: row.id, issuer: row.issuer }, claims: { sub: 'alice' } },
```
Reviewer comment:
> P3: The accepted-token case asserts only a subset via `toMatchObject`, so a regression that leaves the `token`/`credential` or the request `headers` on the returned `Verified` would still pass here. Add assertions that the value exposes neither, matching what the driver unit test already checks, so the contract holds at the dispatcher boundary this test is meant to verify.
>
> ```suggestion
> expect(result).toMatchObject({
> 			ok: true,
> 			value: { source: { id: row.id, issuer: row.issuer }, claims: {...

**Problem:** The test uses `toMatchObject` which only verifies the presence of some properties, but it doesn't check that other sensitive properties like `token` or `credential` are absent from the result, allowing a potential regression to pass.

**Suggested comment:** This `toMatchObject` assertion only checks a subset of the contract. Please add assertions to ensure that sensitive properties like `token` or `credential` are not exposed in the returned value, which would prevent a regression.

### Example 2 (`packages/cli/src/__tests__/active-executions.test.ts`)
```diff
+			const executionId = await workerActiveExecutions.add(executionData);
+			workerActiveExecutions.attachWorkflowExecution(executionId, workflowExecution, {
+				isQueueJob: true,
+			});
+
+			const outcome = await raceShutdownAgainstTimeout(workerActiveExecutions);
+
+			expect(outcome).toBe('shutdown');
```
Reviewer comment:
> P3: The worker test asserts only that shutdown resolves, so it would still pass if a future change started cancelling the enqueued job (`stopExecution`) instead of just dropping it—the PR's core claim that the job stays in the queue for the next worker would silently regress. Assert that the execution was removed without being cancelled.
>
> ```suggestion
> 			expect(outcome).toBe('shutdown');
> 			expect(workerActiveExecutions.getActiveExecutions()).toHaveLength(0);
> 			expect(workflowExecution.cancel)...

**Problem:** The test confirms that a worker shutdown completes, but it doesn't assert that an enqueued job was left in the queue and not cancelled. This means a regression where jobs are incorrectly cancelled on shutdown would not be caught.

**Suggested comment:** This test confirms that the shutdown resolves, but it doesn't verify that the enqueued job was not cancelled. Please add an assertion to ensure the job remains in the queue, which is the core behavior this test should protect against.

### Example 3 (`packages/frontend/editor-ui/src/features/agents/__tests__/AgentBuilderView.test.ts`)
```diff
+		handoffMock.mockReturnValueOnce(false);
+		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
+		routeQuery.continueSessionId = 'thread-1';
+		fetchedSessionThreads.push({ id: 'thread-1', updatedAt: '2026-01-01T00:00:00.000Z' });
+
+		const wrapper = await renderView();
+		wrapper.findComponent({ name: 'AgentPreviewDock' }).vm.$emit('send-to-assistant', fixEvent);
+		await flushPromises();
```
Reviewer comment:
> P3: This test can pass even when the refusal path never runs. If `aiPanelRef` fails to resolve or `onSendPreviewToAssistant` early-returns, `dismissedFixToolCallIds` stays `[]` and the final `toEqual([])` is green without exercising the refusal branch the PR description calls out. Assert the handoff was actually attempted with `expect(handoffMock).toHaveBeenCalled()` after the emit, so a regression that skips the handoff entirely fails the test.
>
> ```suggestion
> 		wrapper.findComponent({ name: 'Ag...

**Problem:** The test sets up a mock to return `false` to test a refusal path, but it never asserts that the function responsible for the handoff was actually called. The test could pass vacuously if the handoff logic is never reached.

**Suggested comment:** This test can pass even if the refusal path is never executed. Please add an assertion to confirm that the handoff function was called, ensuring the logic you're testing is actually being exercised.

### Example 4 (`packages/cli/src/modules/inbound-auth-core/__tests__/inbound-auth-core.module.test.ts`)
```diff
@@ -34,6 +36,7 @@ describe('InboundAuthCoreModule', () => {
 
 		beforeAll(async () => {
 			Container.set(TrustedSourceDbStore, dbStore);
+			Container.set(TrustedSourceDiscoveryService, mock<TrustedSourceDiscoveryService>());
```
Reviewer comment:
> P3: The TrustedSourceDiscoveryService mock is dead setup: it is registered but never resolved or asserted anywhere in this file, and the AuthenticationService DI graph this test exercises (OAuth2AuthenticationService → Oauth2BearerDriver → TrustedSourceStore/Logger) never references it. None of the assertions depend on it, so either the import and Container.set line are unnecessary or the test was meant to assert something with it. If discovery is not part of this module test's scope, drop both ...

**Problem:** A mock for `TrustedSourceDiscoveryService` is set up in the test's `beforeAll` block, but it's never used or asserted against in any of the tests. This is either dead code that should be removed or an indication of a missing assertion.

**Suggested comment:** The `TrustedSourceDiscoveryService` mock is set up but never used or asserted. If it's not needed for this test's scope, please remove the setup code. Otherwise, please add the relevant assertion that uses it.

### Example 5 (`packages/cli/src/services/__tests__/engine-v2-dispatcher.service.test.ts`)
```diff
+
+				expect(payloadFiles.claimForExecution).toHaveBeenCalledExactlyOnceWith(
+					outputs,
+					executionId,
+				);
+				// The data plane reads the files under the execution path, so they must
+				// be there when it starts.
+				expect(payloadFiles.claimForExecution.mock.invocationCallOrder[0]).toBeLessThan(
```
Reviewer comment:
> P3: The new success-path test pins claim-before-dispatch but never asserts `discard` is not called once the data plane accepts the run. `discard` physically deletes the payload files, so a regression that also discards after a successful start would pass this whole suite. Add `expect(payloadFiles.discard).not.toHaveBeenCalled();` to 'moves them under the execution before the data plane is called' so the ownership transfer to the execution is guarded on both sides.

**Problem:** The test verifies that payload files are claimed for an execution, but it doesn't assert that the `discard` function is *not* called. A regression that incorrectly discards the files after a successful claim would pass the test.

**Suggested comment:** To fully guard the ownership transfer, please add an assertion that `payloadFiles.discard` was not called on the success path. This will prevent a regression where files are deleted even after a successful claim.

## Evidence
Raised 111 times across 74 PRs (2 by people, 109 by AI reviewers). Example: PR #40279, packages/cli/src/modules/inbound-auth-core/__tests__/inbound-auth-core.module.test.ts.

Most repeated patterns:
- Ineffective or incorrect test mocking: 19 comments across 15 PRs
- Test logic does not effectively detect regressions: 16 comments across 15 PRs
- Tests Have Flawed Logic or Missing Assertions: 5 comments across 4 PRs
