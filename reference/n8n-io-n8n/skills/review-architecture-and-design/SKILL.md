---
name: review-architecture-and-design
description: Flag N+1 query patterns where code makes multiple database calls inside a loop.
---

## When to apply
Apply this skill when reviewing code that retrieves data from a database, especially when there are loops involved. This is common in repositories, services, or any code that processes collections of items that require related data to be fetched.

## What to flag
- A `for...of` or `forEach` loop that contains an `await` for a database query method.
- Calling a function that performs a database read for each element of an array or collection inside a loop.
- Multiple separate database operations (e.g., several `SELECT`s or a `SELECT` followed by a `DELETE` in a loop) that could be consolidated into fewer, more comprehensive queries.
- Code that loops over a collection and performs a database query for each item, rather than fetching all data in a single batch operation.

## What good looks like
Instead of querying the database for each item in a collection, the code should perform a single bulk query to fetch all the necessary data at once. For example, collect the IDs from the initial set of items and use a `WHERE IN (...)` clause to retrieve all related records in one database call.

## Example violations

### Example 1 (`packages/cli/src/modules/agents/repositories/agent-budget-spend.repository.ts`)
```diff
+		entries: AgentBudgetSpendEntry[],
+	): Promise<AgentBudgetSpendTotal[]> {
+		return await this.runInTransaction({}, async (manager) => {
+			const inserted = await this.insertAppliedCall(manager, callId);
+			if (!inserted) {
+				const totals: AgentBudgetSpendTotal[] = [];
+				for (const entry of entries) {
+					const totalUsd = await this.readTotalWith(manager, entry.key);
```
Reviewer comment:
> Reading one row at a time in a loop is an antipattern ([n+1 query](https://planetscale.com/blog/what-is-n-1-query-problem-and-how-to-solve-it)). This should be done in a single query

**Problem:** The code iterates through a list of `entries` and calls `readTotalWith` for each one inside a `for` loop. This results in an N+1 query problem, as it makes a separate database call for every entry.

**Suggested comment:** Reading one row at a time in a loop is an N+1 query anti-pattern. Please refactor this to use a single query to fetch all the totals at once.

### Example 2 (`packages/@n8n/db/src/repositories/workflow-history.repository.ts`)
```diff
@@ -160,26 +160,36 @@ export class WorkflowHistoryRepository extends BaseRepository<WorkflowHistory> {
 				startDate,
 			})
 			.orderBy('wh.createdAt', 'ASC')
+			.addOrderBy('wh.versionId', 'ASC')
```
Reviewer comment:
> nit: Could we reduce `pruneHistory` from four database calls to two while preserving its behavior?
>
> This would improve concurrency (a _little_ bit), but this function is also causing N+1 (we loop on every workflow).
>
> 1. Use one SELECT to fetch history, the current version ID, and a publication-history `EXISTS` flag. Keep protected versions in the results because they affect grouping.
> 2. Run `groupWorkflows` unchanged
> 3. Use one DELETE for the selected IDs. Retain the `name IS NULL` and `descrip...

**Problem:** The `pruneHistory` function executes multiple database calls within a process that loops over workflows, leading to an N+1 query situation and reduced concurrency. The reviewer noted that four database calls could be reduced to two.

**Suggested comment:** This function appears to be causing an N+1 query issue by looping over workflows and making multiple database calls. Could these operations be consolidated into fewer, more efficient bulk queries to improve performance?

## Evidence
Raised 42 times across 30 PRs (20 by people, 22 by AI reviewers). Example: PR #40138, packages/cli/src/modules/agents/repositories/agent-budget-spend.repository.ts.

Most repeated patterns:
- N+1 query patterns cause inefficient database access: 4 comments across 2 PRs
