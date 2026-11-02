---
name: review-build-config-and-dependencies
description: Flag configuration changes that are incomplete or inconsistent across related files.
---

## When to apply
Apply this skill when changes are made to configuration files, especially for linting (e.g., `eslint.config.mjs`, `oxlint.config.mts`), CI, or other developer tooling. Look for situations where a change in one file necessitates a change in another related file, but the second change is missing.

## What to flag
- A setting (like a rule exemption or file path) is removed from one linting configuration file but not from a parallel one (e.g., removed from `eslint.config.mjs` but not `oxlint.config.mts`).
- A new linting configuration (e.g., `oxlint.config.mts`) is introduced but is missing a plugin that was part of the previous setup, causing a rule to be unenforced.
- A new linting configuration disables a rule that was enforced in the configuration it replaces, creating an undocumented gap in code quality coverage.
- A tooling configuration file is updated in a way that conflicts with a package's local configuration (e.g., a script expects an ESLint config but the package only has Oxlint).

## What good looks like
All related configuration files are updated consistently. When migrating from one tool to another (e.g., ESLint to Oxlint), the new configuration should maintain feature and rule parity with the old one, unless a change is explicitly documented and approved. If an entry is removed from one config, it should be removed from all related active configs.

## Example violations

### Example 1 (`packages/cli/eslint.config.mjs`)
```diff
@@ -363,7 +363,6 @@ export default defineConfig(
 		files: [
 			'./src/modules/instance-reporting.ee/instance-reporting-scheduler.service.ts',
 			'./src/services/pruning/executions-pruning.service.ts',
-			'./src/services/workflow-statistics-rollup.service.ts',
```
Reviewer comment:
> P2: The ratchet is still disabled in the CLI's active Oxlint config, so this deletion does not actually remove the workflow-statistics service exemption from CI. Remove the same path from `packages/cli/oxlint.config.mts` as well.

**Problem:** A ratchet exemption for a service was removed from the `eslint.config.mjs` file, but the same exemption was not removed from the active `oxlint.config.mts` file. This means the exemption is still in effect, making the change incomplete.

**Suggested comment:** This change removes the exemption from the ESLint config, but it's still present in the active Oxlint config. Please remove the path from `packages/cli/oxlint.config.mts` as well to ensure the exemption is fully removed from CI.

### Example 2 (`packages/@n8n/workflow-sdk/oxlint.config.mts`)
```diff
@@ -0,0 +1,55 @@
+import { backendConfig } from '@user/oxlint-config/backend';
+import { defineConfig } from 'oxlint';
+
+export default defineConfig({
+	extends: [backendConfig],
+	options: { typeAware: true },
+	jsPlugins: [
```
Reviewer comment:
> P2: Custom agent: **QA & DX**
>
> This override is dead because the config's top-level `jsPlugins` list omits `@n8n/eslint-config/plugin`, which provides `n8n-local-rules/no-interpolation-in-regular-string`. Keep that plugin alongside the community plugin so the rule remains enforced outside these 11 legacy files; the rule is not listed as an approved Oxlint gap.

**Problem:** A new `oxlint.config.mts` file was added for a package, but it omits the `@n8n/eslint-config/plugin`. This plugin provides a local lint rule that is now unenforced, creating a gap in code quality checks.

**Suggested comment:** This new Oxlint configuration is missing the `@n8n/eslint-config/plugin`, which provides the `n8n-local-rules/no-interpolation-in-regular-string` rule. Please add the plugin to the `jsPlugins` list to ensure the rule remains enforced.

### Example 3 (`packages/@n8n/tournament/oxlint.config.mts`)
```diff
+import { baseConfig } from '@user/oxlint-config/base';
+import { defineConfig } from 'oxlint';
+
+export default defineConfig({
+	extends: [baseConfig],
+	options: { typeAware: true },
+	rules: {
+		'typescript/no-deprecated': 'off',
```
Reviewer comment:
> P2: `typescript/no-deprecated: 'off'` is a new override: the removed ESLint config (`packages/@n8n/tournament/eslint.config.mjs`) disabled only `no-restricted-types`, `no-implied-eval`, `no-explicit-any`, and `unicorn/filename-case`. The oxlint base layer enforces `typescript/no-deprecated` at error, and this drop is not recorded in `scripts/lint-parity/oxlint-gap.json` or the migration plan, so it is an undocumented extra gap that CI cannot catch. If tournament's source is clean of deprecated-A...

**Problem:** A new `oxlint.config.mts` file for a package explicitly disables the `typescript/no-deprecated` rule. This rule was enforced by the previous ESLint configuration, and disabling it creates an undocumented gap in linting coverage.

**Suggested comment:** This new Oxlint config disables the `typescript/no-deprecated` rule, which was enforced by the previous ESLint config. This creates an undocumented linting gap. Please remove this override or document this as an intentional change.

## Evidence
Raised 36 times across 22 PRs (0 by people, 36 by AI reviewers). Example: PR #39971, packages/@n8n/instance-ai/oxlint.config.mts.

Most repeated patterns:
- Incorrect or incomplete Oxlint configuration: 10 comments across 8 PRs
- Overly broad or unnecessary lint rule overrides: 4 comments across 2 PRs
- Misconfigured CI/CD or code ownership rules: 3 comments across 2 PRs
