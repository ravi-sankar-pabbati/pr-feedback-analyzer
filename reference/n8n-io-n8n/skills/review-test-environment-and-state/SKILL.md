---
name: review-test-environment-and-state
description: Flag tests that leak state or resources, which can cause flaky or order-dependent tests.
---

## When to apply
Apply this skill when reviewing changes in test files (e.g., `*.test.ts`, `*.spec.ts`). Pay close attention to tests that create external resources, interact with a database, modify shared state, or have complex setup/teardown logic.

## What to flag
- Temporary files or directories are created (e.g., with `mkdtempSync`) without a corresponding cleanup call (e.g., `rmSync`) in an `afterEach` or `afterAll` block.
- Shared, module-scoped state (e.g., a Pinia store) is modified by a test, but not reset in a `beforeEach` or `afterEach` hook.
- Resource setup (e.g., creating API clients, database entries) occurs before a `try` block, while the cleanup logic is inside the corresponding `finally` block.
- A `finally` block contains multiple, sequential cleanup calls without individual error handling, risking that a failure in one step prevents subsequent cleanup.

## What good looks like
All temporary resources created during a test are reliably removed in an `afterEach` or `afterAll` block. Shared state is reset before each test runs, typically in a `beforeEach` hook. Setup and cleanup logic is structured (e.g., moving setup into the `try` block) to guarantee that cleanup runs even if setup fails.

## Example violations

### Example 1 (`packages/@n8n/instance-ai/evaluations/discovery/__tests__/skill-overrides.test.ts`)
```diff
+/** The bundled skills with every skill present, independent of the agents module flag. */
+function bundledSource() {
+	return loadRuntimeSkillSourceFromDirectory(INSTANCE_AI_SKILLS_DIR, {
+		transformInstructions: substituteSkillPlaceholders,
+	});
+}
+
+function skillFile(name: string, body: string): string {
```
Reviewer comment:
> P3: `skillFile` creates temp directories with `mkdtempSync` that are never removed, so each test run leaves `skill-override-*` dirs behind under the system temp dir. Track the created dirs and remove them with `rmSync(dir, { recursive: true, force: true })` in an `afterAll`, matching the cleanup pattern used by other eval tests such as `prebuilt-workflows.test.ts`.

**Problem:** The test creates temporary directories using `mkdtempSync` but never deletes them, leaving artifacts on the file system after each test run.

**Suggested comment:** This test appears to create temporary directories that are never removed. Please add an `afterAll` hook to track and remove these directories to prevent leaving artifacts on the file system.

### Example 2 (`packages/frontend/editor-ui/src/features/workflows/components/WorkflowShareModal.ee.test.ts`)
```diff
+		expect(modalBusEmitMock).not.toHaveBeenCalledWith('close');
+	});
+
+	it('saves sharing changes after initial loading when closing the modal', async () => {
+		const workflowId = 'workflow-1';
+		const fetch = Promise.withResolvers<ReturnType<typeof createTestWorkflow>>();
+		confirmMock.mockResolvedValueOnce(MODAL_CONFIRM);
+		workflowsStore.isWorkflowSaved = { [workflowId]: true };
```
Reviewer comment:
> P2: This test leaks shared store state into the later tests. The pinia is created once at module scope and reused by every render, and `beforeEach` never resets `workflowsStore.isWorkflowSaved` or `workflowsListStore.fetchWorkflow`. The following `personal space restriction` tests render with id `workflow-1`, so after this test they hit the `fetchWorkflow` branch in `initialize` and consume the stale (already-resolved) promise from this test, silently depending on test order. Reset `workflowsSto...

**Problem:** The test modifies a shared Pinia store but doesn't reset the state afterwards. This causes state to leak into subsequent tests, making them dependent on test execution order.

**Suggested comment:** This test modifies a shared store but doesn't seem to reset it afterwards. To prevent state from leaking between tests and causing order-dependency, please reset the store's state in a `beforeEach` or `afterEach` hook.

### Example 3 (`packages/quality/testing/playwright/tests/infrastructure/agents/capability-activation.spec.ts`)
```diff
+				).toBe(true);
+
+				await publish();
+				for (const main of [0, 1]) await runProduction(main, `published-disabled-${main}`, false);
+			} finally {
+				for (const stream of streams) stream.disconnect();
+				await ingress.agents.delete(project.id, agent.id);
+				await ingress.request.delete(`/rest/credentials/${credential.id}`);
```
Reviewer comment:
> P3: Cleanup only runs inside `finally`, but the credential and agent are created before the `try` block and `mockModel()` also runs there — if setup throws, both are leaked. Inside `finally`, a failure from `agents.delete` skips the credential deletion entirely. Move all setup and mock registration inside the `try`, or guard each cleanup step (e.g., `try { await agents.delete(...) } finally { await ...delete(credential) }`) so the credential is always removed.

**Problem:** Resources are created before a `try...finally` block. If the setup code throws an error, the `finally` block containing the cleanup logic is never reached, causing the resources to be leaked.

**Suggested comment:** Resource creation happens before the `try` block, but cleanup is inside `finally`. If setup fails, the resources will be leaked. Please move all setup logic that can fail into the `try` block to ensure cleanup always runs.

## Evidence
Raised 8 times across 8 PRs (1 by people, 7 by AI reviewers). Example: PR #40063, packages/@n8n/instance-ai/evaluations/discovery/__tests__/skill-overrides.test.ts.

Most repeated patterns:
- Tests fail to clean up resources and state: 3 comments across 3 PRs
