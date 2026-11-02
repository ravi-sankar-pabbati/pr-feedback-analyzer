---
name: review-security
description: GitHub Actions checkout steps should disable credential persistence by setting `persist-credentials: false`.
---

## When to apply
Apply this skill when changes are made to GitHub Actions workflow files (ending in `.yml` or `.yaml` in the `.github/workflows/` directory) that include a step using `actions/checkout`.

## What to flag
- A step in a GitHub Actions workflow file (`.github/workflows/*.yml`) uses `actions/checkout`.
- The `checkout` step has no `with:` block.
- The `checkout` step has a `with:` block, but it's missing the `persist-credentials: false` setting.

## What good looks like
The `actions/checkout` step should explicitly disable credential persistence by setting `persist-credentials: false` in its `with` block. This prevents the `GITHUB_TOKEN` or other credentials from being saved to the git config, which is a security best practice.
```yaml
- uses: actions/checkout@v4
  with:
    persist-credentials: false
```

## Example violations

### Example 1 (`.github/workflows/docker-build-smoke.yml`)
```diff
@@ -93,7 +93,7 @@
     needs: gate
     if: ${{ !github.event.pull_request.head.repo.fork && needs.gate.outputs.build == 'true' }}
     steps:
-      - uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd # v6.0.2
+      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
```
Reviewer comment:
> ## zizmor /
>
> credential persistence through GitHub Actions artifacts: does not set persist-credentials: false
>
> [Show more details](https://github.com/n8n-io/n8n/security/code-scanning/1346)

**Problem:** This GitHub Actions workflow's `checkout` step is missing a `with` block and does not disable credential persistence, creating a security risk.

**Suggested comment:** Please add `persist-credentials: false` to the `checkout` action. This prevents credentials from being persisted, which is a security risk.

### Example 2 (`.github/workflows/test-evals-routing.yml`)
```diff
+      OUTPUT_DIR: ${{ github.workspace }}/routing-eval-output
+
+    steps:
+      - name: Checkout
+        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
+        with:
+          ref: ${{ inputs.branch || github.ref }}
+          fetch-depth: 1
```
Reviewer comment:
> ## zizmor /
>
> credential persistence through GitHub Actions artifacts: does not set persist-credentials: false
>
> [Show more details](https://github.com/n8n-io/n8n/security/code-scanning/1425)

**Problem:** The `checkout` step in this workflow has a `with` block but is missing `persist-credentials: false`, which could allow credentials to be persisted.

**Suggested comment:** The `checkout` action's `with` block is missing `persist-credentials: false`. Please add this setting to prevent credentials from being persisted.

## Evidence
Raised 37 times across 20 PRs (1 by people, 36 by AI reviewers). Example: PR #40251, .github/workflows/docker-build-smoke.yml.

Most repeated patterns:
- Credential persistence not disabled in GitHub Actions: 12 comments across 4 PRs
- Improper Handling of Authentication and Authorization Tokens: 6 comments across 3 PRs
- Sensitive data is not being redacted or scrubbed: 4 comments across 3 PRs
