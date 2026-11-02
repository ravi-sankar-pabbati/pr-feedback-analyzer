---
name: review-api-design-and-contracts
description: Flag breaking changes to public contracts that are not accompanied by a version update.
---

## When to apply
Apply this skill when reviewing changes to public-facing APIs, node operations, or shared component libraries. Look for modifications to data structures, function signatures, or component props that could break existing integrations or workflows.

## What to flag
- A change to a node's output data format or structure that is not gated by a new node version.
- A change to the data type, format, or semantic meaning of a field in a public API response.
- The removal of a variant, option, or value from an exported type or enum used in a public component's props.
- A change to a function's behavior that alters its output for the same inputs, affecting all existing versions.
- Modifying a data processing function that is used across multiple versions of a node, causing its output to change for all of them.
- An API response field's value changing under conditions where it previously had a different value (e.g., `finished` being `false` for errored runs when it was previously `true`).

## What good looks like
Instead of changing the behavior for all existing versions, breaking changes should be introduced in a new version of the API, node, or component. This preserves backward compatibility for existing clients and workflows.

## Example violations

### Example 1 (`packages/nodes-base/nodes/SpreadsheetFile/v2/fromFile.operation.ts`)
```diff
@@ -208,7 +208,7 @@ export async function execute(
 				}
 
 				// Convert it to json
-				const sheetToJsonOptions: Sheet2JSONOpts = {};
+				const sheetToJsonOptions: Sheet2JSONOpts = { raw: options.rawData ?? false };
```
Reviewer comment:
> P2: This changes the output of released versions of Extract From File (v1, v1.1) and Spreadsheet File (v2) without a version gate: any existing workflow with RAW Data disabled now gets formatted cell text instead of raw values — dates switch from serial numbers (numbers) to formatted strings, and currency/percentage-formatted numbers become strings too. Previous workflows silently receive different values and types. Gate this behind a new node version (this file already distinguishes behavior by...

**Problem:** A change to a node operation alters the output data format for all existing versions of the node, which will break user workflows that rely on the old format.

**Suggested comment:** This change modifies the output format for existing node versions, which can break workflows that depend on the previous data structure. Please introduce a new node version to contain this breaking change.

### Example 2 (`packages/cli/test/integration/public-api/executions.test.ts`)
```diff
+			const workflow = await createWorkflow({}, owner);
+			const execution = await createExecution({ status, finished: status !== 'success' }, workflow);
+
+			const response = await authOwnerAgent.get(`/executions/${execution.id}`);
+
+			expect(response.statusCode).toBe(200);
+			expect(response.body).toEqual(
+				expect.objectContaining({ status, finished: status === 'success' }),
```
Reviewer comment:
> P2: This assertion codifies `finished === (status === 'success')`, which flips the public field for errored runs. Before this PR the controller returned the stored `finished` value, and the v2 engine wrote `finished: true` for a run that completed with an error, so `GET /executions/:id` reported `finished: true` for `status: 'error'` and now reports `false`. The OpenAPI spec for the field still says "Whether the execution ran to completion", which errored runs did. Clients polling the deprecated...

**Problem:** The semantic meaning of the `finished` field in an API response has been changed for errored executions, which contradicts the OpenAPI specification and breaks clients expecting the previous behavior.

**Suggested comment:** Changing the meaning of the `finished` field for errored executions is a breaking change for clients that rely on the previous behavior and the OpenAPI spec. Please revert this change to maintain backward compatibility.

### Example 3 (`packages/frontend/@n8n/design-system/src/types/button.ts`)
```diff
@@ -3,10 +3,10 @@ import { type ClassValue } from 'clsx';
 import { type IconSize } from './icon';
 import { type IconName } from '../components/N8nIcon/icons';
 
-const BUTTON_VARIANT = ['solid', 'subtle', 'ghost', 'outline', 'destructive', 'success'] as const;
+const BUTTON_VARIANT = ['solid', 'brand', 'ghost', 'outline', 'destructive', 'success'] as const;
```
Reviewer comment:
> P2: Removing 'subtle' from ButtonVariant breaks @user/mcp-apps's open-in-n8n-button.vue, which declares `variant?: 'solid' | 'subtle'` with default `'subtle'` and binds it to `N8nButton :variant="variant"`. Its tsconfig maps `@n8n/design-system` to the design-system source, so vue-tsc now rejects 'subtle' as not assignable to `ButtonVariant | LegacyButtonVariant`; at runtime the Button component's CSS module no longer has a `.subtle` class (removed along with this type), so the button silently fa...

**Problem:** A variant is removed from a Button component's props, which is a breaking change for external applications that use this variant.

**Suggested comment:** Removing the 'subtle' variant from `ButtonVariant` is a breaking change for components that use it. Please re-add the variant to avoid breaking external integrations.

### Example 4 (`packages/nodes-base/nodes/Telegram/GenericFunctions.ts`)
```diff
+			const verbatim = isFenceMarker || (format === 'markdown' ? inFence : inVerbatimHtml);
+			const isSoftBreak =
+				!verbatim &&
+				line.trim() !== '' &&
+				nextLine.trim() !== '' &&
+				!(format === 'markdown' && (TABLE_ROW_REGEX.test(line) || TABLE_ROW_REGEX.test(nextLine)));
+
+			return isSoftBreak ? `${line}<br>` : line;
```
Reviewer comment:
> P2: Custom agent: **Security**
>
> `materializeRichMessageLineBreaks` changes the existing `richMessageText` payload for every Telegram node version. Add a new node version and retain the original content path for older versions.

**Problem:** A shared function is modified, changing the message payload for all versions of the Telegram node, which breaks existing user configurations.

**Suggested comment:** Modifying the message payload for all existing node versions is a breaking change. Please gate this change behind a new node version to preserve the behavior of older versions.

## Evidence
Raised 42 times across 21 PRs (8 by people, 34 by AI reviewers). Example: PR #40074, packages/cli/src/public-api/v1/openapi-gen/decorator-routes.ts.

Most repeated patterns:
- Inaccurate or Incomplete OpenAPI Specification: 5 comments across 4 PRs
- API contract allows invalid data types or values: 5 comments across 2 PRs
