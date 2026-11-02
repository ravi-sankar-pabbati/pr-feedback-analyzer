---
name: review-code-quality-and-style
description: Improve code clarity through better naming, formatting, or use of constants and established patterns.
---

## When to apply
Apply this skill when reviewing code that is functionally correct but could be made clearer, more readable, or more maintainable. This includes situations where naming could be improved, formatting is inconsistent, magic numbers are used, or existing helpers and constants are ignored.

## What to flag
- A function or variable name that could be more descriptive.
- An `if` statement without braces, especially for early exits.
- An `await` call that is inlined within a `return` or other expression.
- A magic number (like -1) used where a named constant exists and would be clearer.
- A deprecated function, property, or method being used when a direct replacement is available.
- Custom CSS styles that duplicate an existing shared mixin.
- A long or complex expression that could be broken into multiple lines or variables for readability.

## What good looks like
Good code uses clear and descriptive names for functions and variables. It follows consistent formatting conventions, such as using braces for all `if` statements and breaking complex lines for readability. It uses named constants instead of magic numbers, and prefers existing helpers, mixins, and modern APIs over custom implementations or deprecated code.

## Example violations

### Example 1 (`packages/cli/src/controllers/__tests__/me.controller.test.ts`)
```diff
@@ -38,7 +38,7 @@ describe('MeController', () => {
 	const userRepository = mockInstance(UserRepository);
 	const mockMfaService = mockInstance(MfaService);
 	mockInstance(InvalidAuthTokenRepository);
-	mockInstance(License).isWithinUsersLimit.mockReturnValue(true);
+	mockInstance(LicenseState).getMaxUsers.mockReturnValue(-1);
```
Reviewer comment:
> P3: Use the `UNLIMITED_LICENSE_QUOTA` constant instead of the literal `-1` sentinel. Every other `getMaxUsers` mock in the repo (`auth.service.test.ts`, `user.service.test.ts`, `public-api-controller.registry.test.ts`) imports `UNLIMITED_LICENSE_QUOTA` from `@n8n/constants` precisely so this value reads as 'unlimited quota' rather than a magic number.

**Problem:** A magic number `-1` is used to represent an unlimited quota, but a named constant `UNLIMITED_LICENSE_QUOTA` exists for this purpose and would make the code's intent clearer.

**Suggested comment:** Please use the `UNLIMITED_LICENSE_QUOTA` constant instead of the literal `-1`. This makes the code's intent of an 'unlimited quota' more explicit and is consistent with its usage elsewhere in the codebase.

### Example 2 (`packages/cli/src/modules/ldap.ee/ldap.controller.ee.ts`)
```diff
-
-	/** Blank the bind password before returning the config over HTTP. */
-	private redactConfig(config: LdapConfig): LdapConfig {
-		return {
-			...config,
-			bindingAdminPassword: [REDACTED] ? CREDENTIAL_BLANKING_VALUE : '',
-		};
+		return redactLdapConfig(await this.ldapService.loadConfig());
```
Reviewer comment:
> Nit: Inlined awaits tend to be less readable IMO.
> ```suggestion
>         const ldapConfig = await this.ldapService.loadConfig();
>
> 		return redactLdapConfig(ldapConfig);
> ```

**Problem:** An `await` call is inlined inside a `return` statement, which can make the code harder to read and debug.

**Suggested comment:** Inlined `await` calls can be less readable. Consider awaiting the result into a separate variable before returning it to improve clarity.

### Example 3 (`packages/@n8n/instance-ai/src/tools/data-tables.tool.ts`)
```diff
+}
+
+/**
+ * Report a table that a column action changed. The action accepts a table name
+ * as `dataTableId`, so resolve it to the table's ID. A failed lookup must not
+ * fail the change that already happened.
+ */
+async function reportResolvedDataTable(context: InstanceAiContext, input: DataTableReferenceInput) {
```
Reviewer comment:
> nitpick/non-blocker - `reportChangedDataTable` might be clearer?

**Problem:** The function name `reportResolvedDataTable` is not as clear as it could be. The reviewer suggested `reportChangedDataTable` would better describe what the function does.

**Suggested comment:** Could this function be renamed for clarity? A name like `reportChangedDataTable` might better reflect that it reports a table that has been changed.

### Example 4 (`packages/@n8n/workflow-sdk/src/workflow-builder/layout-utils.ts`)
```diff
+
+		return { graph: subgraph, aiGraphs, boundingBox: boundingBoxFromGraph(subgraph) };
+	});
+}
+
+/** Arrange disconnected components vertically, matching the existing tidy-up order. */
+function arrangeSubgraphs(subgraphs: readonly LayoutSubgraph[]): dagre.graphlib.Graph | undefined {
+	if (subgraphs.length <= 1) return undefined;
```
Reviewer comment:
> nit & also subjective, but i find braces much more readable/clear, specially in this early exits
> ```ts
> if (subgraphs.length <= 1) {
>   return undefined;
> }
> ```

**Problem:** An `if` statement used for an early exit is missing curly braces, which can make the code less readable and potentially lead to bugs if more statements are added later.

**Suggested comment:** For better readability and to prevent potential issues, please add curly braces to this `if` statement, even though it's a single line.

### Example 5 (`packages/cli/src/chat/chat-execution-manager.ts`)
```diff
@@ -87,6 +87,7 @@ export class ChatExecutionManager {
 			name: workflowData.name,
 			nodes: workflowData.nodes,
 			connections: workflowData.connections,
+			// oxlint-disable-next-line typescript/no-deprecated
 			active: workflowData.active,
```
Reviewer comment:
> P3: This deprecation is directly fixable, so it belongs in the "clear, automatically fixable cases" the PR says it corrects rather than in the permanent baseline. `WorkflowEntity.active` is deprecated with the instruction to rely on `activeVersionId` (packages/@n8n/db/src/entities/workflow-entity.ts:38), and `workflowData` carries `activeVersionId`. Replace the access and drop the disable comment.
>
> ```suggestion
> 			active: workflowData.activeVersionId !== null,
> ```

**Problem:** The code uses a deprecated property `workflowData.active` and suppresses the warning, even though a direct, recommended replacement (`workflowData.activeVersionId !== null`) is available.

**Suggested comment:** Instead of suppressing the deprecation warning, please replace the use of the deprecated `active` property with the recommended alternative, `activeVersionId !== null`.

## Evidence
Raised 17 times across 10 PRs (12 by people, 5 by AI reviewers). Example: PR #40081, packages/@n8n/instance-ai/src/tools/data-tables.tool.ts.

Most repeated patterns:
- Code lacks clarity and readability: 10 comments across 5 PRs
