---
name: review-ui-and-ux
description: Flag visual defects, incorrect component behavior, or missing user feedback in the UI.
---

## When to apply
This skill applies to changes in UI components and their associated logic or styling. It should be used when the visual output or behavior of the UI does not match the intended design, especially in how it responds to different application states or user actions.

## What to flag
- A component is incorrectly shown or hidden because its visibility is tied to the wrong state variable.
- A component's style breaks in a specific state (like hover or active) due to incomplete or incorrect CSS variable overrides.
- The wrong UI component is used, resulting in a visual presentation that doesn't match the design requirements.
- An action that can fail (like an API request) does not provide any visual feedback (e.g., an error toast) to the user upon failure.
- UI logic that updates content results in a temporary visual glitch, like showing the same item in two different places.
- A UI element is incorrectly sized or aligned with adjacent elements.
- A visual effect or state does not work as intended due to a missing CSS class definition.

## What good looks like
The UI should be free of visual defects, render components and their states correctly according to the intended design, and provide clear feedback to the user for all actions. Logic controlling visibility and content should be robust, and styling should be consistent and correct across all states and interactions.

## Example violations

### Example 1 (`packages/frontend/editor-ui/src/features/agents/components/AgentChatPanel.vue`)
```diff
-		),
-		indicator:
-			backgroundJobStatuses.value[
-				job.kind === 'workflow' && job.status === 'running' ? 'waiting' : job.status
-			],
-	})),
+	backgroundJobs.value.flatMap((job) => {
+		if (job.status === 'paused') return [];
```
Reviewer comment:
> P2: Custom agent: **Frontend**
>
> When every retained job is `paused`, this filter leaves `backgroundJobRows` empty but `showBackgroundJobs` still mounts the card from `backgroundJobs.value.length`; the user sees an empty finished-style task card. Base visibility on the filtered rows (for example, `backgroundJobRows.value.length`) so the card is hidden while paused jobs remain retained.

**Problem:** A UI card for background jobs is still visible even when all jobs are filtered out and the list is empty. The visibility logic is based on the total number of jobs, not the number of jobs currently being displayed.

**Suggested comment:** When all jobs are filtered out, the card remains visible but empty. Please base the card's visibility on the length of the filtered list to ensure it's hidden when there are no jobs to display.

### Example 2 (`packages/frontend/@n8n/design-system/src/css/message-box.scss`)
```diff
+				var(--color--primary),
+				light-dark(white, black) 12%
+			);
+			--button--color: var(--text-color--inverse);
+			--button--border-color: var(--color--primary);
+			--button--border--shadow: 0 0 0 1px var(--button--border-color);
+			--button--border--shadow--hover: 0 0 0 1px var(--button--border-color--hover);
+			--button--border--shadow--active: 0 0 0 1px var(--button--border-color--active);
```
Reviewer comment:
> P2: `btn--confirm`'s 1px border disappears on hover/active: this block overrides `--button--border-color` but leaves `--button--border-color--hover/--active` at `transparent`, inherited from the shared `.btn--confirm, .btn--cancel` rule. The new `--button--border--shadow*` vars are also never rendered — the `.el-message-box` buttons use `box-shadow: var(--button--shadow*)` (all `none`) with a real `border`, not the `inset var(--button--border--shadow)` composition Button.vue uses. Add the hover/...

**Problem:** A button's border disappears when hovered or active because the CSS variables for those states are not correctly overridden, inheriting a transparent border color.

**Suggested comment:** The button's border disappears on hover and active states. Ensure that the `--button--border-color--hover` and `--button--border-color--active` variables are correctly overridden for this component to maintain the border.

### Example 3 (`packages/frontend/editor-ui/src/features/credentials/gatewayCreditsPromotion/GatewayCreditsPromotion.vue`)
```diff
+<script setup lang="ts">
+import { N8nCallout } from '@user/design-system';
+
+defineProps<{ text: string }>();
+</script>
+
+<template>
+	<N8nCallout theme="secondary" iconless data-test-id="gateway-credits-promotion">
```
Reviewer comment:
> P2: According to linked Linear issue NODE-6084, this promotion should use the Firecrawl disclaimer’s small, italic, subtle text—not the purple offer box. Render it as disclaimer-style subtext instead of a secondary callout.

**Problem:** A promotional message is displayed using a prominent `N8nCallout` component, but the design specification called for a more subtle, small, italic text style.

**Suggested comment:** This promotion is using a callout box, but the design calls for a more subtle disclaimer-style text. Please render this as small, italic subtext to match the intended design.

### Example 4 (`packages/frontend/editor-ui/src/features/agents/components/AgentChannelModal.vue`)
```diff
+			trackSetupFailure(N8N_CHAT_INTEGRATION_TYPE, 'persist');
+			return;
+		}
+		if (!(await persistDescription(description))) return;
+		if (settingUp) {
+			await connect(N8N_CHAT_INTEGRATION_TYPE, '');
+		}
+	} catch {
```
Reviewer comment:
> If the connect request fails, this catch records telemetry but shows no error. `useAgentIntegrationStatus` stores `errorMessage`, but the new n8n Chat view does not render it.
> Could we show an error toast here and add a rejected-connect case to the modal tests?

**Problem:** A failed connection request is caught in a `try...catch` block, but no error message is shown to the user, leaving them unaware that the action failed.

**Suggested comment:** If this connection request fails, the user isn't shown an error. Please add a toast or other visual feedback in the catch block to inform the user of the failure.

### Example 5 (`packages/frontend/@n8n/design-system/src/components/N8nEmptyState/EmptyStateIconCards.vue`)
```diff
};
+const beat = () => {
+	if (nextSide === 'left') {
+		swapLeft();
+		nextSide = 'right';
+	} else {
+		swapRight();
+		nextSide = 'left';
```
Reviewer comment:
> P2: With exactly three side icons, the first left beat advances from index 0 to 1 while the right card starts at index 1, so both tiles show the same icon for 1.2 seconds shortly after mount. Start on the right for this initial offset to keep the cards distinct.

**Problem:** In an icon card animation, the logic for swapping icons can lead to the same icon being displayed in two different cards simultaneously for a short period.

**Suggested comment:** The logic for updating the icon cards can cause a duplicate icon to be displayed briefly. Please adjust the update sequence to ensure the icons shown are always distinct.

## Evidence
Raised 33 times across 16 PRs (3 by people, 30 by AI reviewers). Example: PR #40285, packages/frontend/editor-ui/src/features/ndv/parameters/components/ParameterInputOverrides/FromAiOverrideButton.vue.

Most repeated patterns:
- CSS errors causing UI layout and styling bugs: 11 comments across 6 PRs
- UI elements lack proper accessibility attributes: 3 comments across 3 PRs
