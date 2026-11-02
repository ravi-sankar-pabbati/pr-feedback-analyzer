---
name: review-correctness-and-logic-bugs
description: Flag unsynchronized concurrent operations that can lead to race conditions and data corruption.
---

## When to apply
Apply this skill when reviewing changes that involve concurrent access to shared resources or state. This includes database operations (especially upserts), caching logic, background job processing, and API endpoints that modify the same data.

## What to flag
- An operation that reads data, modifies it, and writes it back without any locking or atomic mechanism, especially if another concurrent operation could modify the same data.
- An `upsert` operation that can overwrite a newer value with an older one in a concurrent scenario.
- Caching logic where a read that started before an invalidation can re-cache stale data after the invalidation completes.
- State transitions that are not atomic, allowing a concurrent operation to act on an object that is in the process of changing state.
- Long-running operations that do not check for cancellation or invalidation signals from concurrent processes, such as a lease being lost.
- Logic that reads state which might be stale due to a previous, concurrent, failed operation that left changes in a buffer.

## What good looks like
Correct code ensures that concurrent operations are properly synchronized to prevent race conditions. This can be achieved by using database-level atomic operations or transactions, adding conditional clauses to updates (e.g., `WHERE timestamp > old_timestamp`), implementing locking mechanisms to serialize access to shared resources, or using signals to abort operations when a required condition (like a lease) is no longer met.

## Example violations

### Example 1 (`packages/cli/src/modules/breaking-changes/breaking-changes.controller.ts`)
```diff
): Promise<BreakingChangeLightReportResult> {
-		const report = await this.service.getDetectionResults(query.version ?? 'v2');
-		return {
-			...report,
-			report: this.getLightDetectionResults(report.report),
-		};
+		const version = query.version ?? 'v2';
+		await this.syncService.syncIfStale(version);
```
Reviewer comment:
> P1: Custom agent: **Backend**
>
> The new report sync can overlap the per-rule endpoint's direct batch-rule scan. `detect()` serializes full scans, but `getDetectionReportForRule()` bypasses that lock and resets/collects the same stateful batch rule, so concurrent requests can corrupt scan state and produce incorrect findings. Route per-rule detection through the same per-version in-flight scan or share the lock around both paths.

**Problem:** Two different API endpoints can be called concurrently to perform scans. They manipulate the same stateful object without any locking, which can lead to corrupted scan results.

**Suggested comment:** Concurrent requests to this endpoint and the per-rule endpoint can corrupt the scan state because they modify the same underlying object without synchronization. Consider using a shared lock to serialize access or routing both operations through a single path that manages scan state.

### Example 2 (`packages/cli/src/modules/agents/repositories/agent-channel-activity.repository.ts`)
```diff
+export class AgentChannelActivityRepository extends Repository<AgentChannelActivity> {
+	constructor(dataSource: DataSource) {
+		super(AgentChannelActivity, dataSource.manager);
+	}
+
+	/** `updatedAt` is explicit because an upsert only overwrites the columns it is given. */
+	async recordInbound(ref: AgentChannelRef, at: Date): Promise<void> {
+		await this.upsert({ ...ref, lastInboundAt: at, updatedAt: at }, [
```
Reviewer comment:
> P2: This upsert can move `lastInboundAt` backwards when multiple bridge processes record the same channel concurrently: a delayed write with an older `at` replaces a newer timestamp. Update the conflict path only when the incoming timestamp is greater, or otherwise serialize these writes, so the settings view always retains the latest inbound date.

**Problem:** A concurrent `upsert` operation can cause a newer timestamp to be overwritten by an older one if a delayed write arrives after a more recent one has already completed.

**Suggested comment:** This `upsert` operation has a race condition where a delayed write could overwrite a more recent timestamp. To prevent `lastInboundAt` from moving backwards, please make the update conditional on the incoming timestamp being greater than the existing one, or otherwise serialize these writes.

### Example 3 (`packages/cli/src/modules/agents/repositories/agent-background-job.repository.ts`)
```diff
+	): Promise<void> {
+		await this.update(
+			{
+				parentAgentId,
+				parentThreadId,
+				parentResourceId,
+				kind: 'subagent',
+				status: In(['running', 'suspended']),
```
Reviewer comment:
> P1: According to linked Linear issue AGENT-1141, an accepted stop must not start another task step. This request marks suspended jobs as paused candidates, but `resumeIfSuspended` can still transition one back to `running` after that marker is committed, allowing a concurrent approval resume to execute work. Add `pauseRequestId: IsNull()` to the `resumeIfSuspended` predicate and handle the failed resume claim so the pause wins.

**Problem:** There's a race condition where a job can be resumed by one process right after another process has marked it to be paused, causing the pause request to be ignored.

**Suggested comment:** A concurrent resume operation can execute work on a job that has just been marked for pausing. To ensure the pause request always wins, please add a condition to the `resumeIfSuspended` query to prevent it from claiming a job that has a pending pause request.

### Example 4 (`packages/cli/src/modules/inbound-auth-core/trusted-source.store.ts`)
```diff
+}
+
+const idKey = (id: string) => `trusted-source:id:${id}`;
+const issuerKey = (issuer: string) => `trusted-source:issuer:${issuer}`;
+const ALL_KEY = 'trusted-source:all';
+// Reads are look-aside, so a read that started before a concurrent write can re-cache the old
+// row after the write invalidated it. We accept that; this TTL caps the stale window at 5 minutes.
+const CACHE_TTL = 5 * Time.minutes.toMilliseconds;
```
Reviewer comment:
> P1: Custom agent: **Backend**
>
> `CacheService.get` can re-cache a pre-update row after `invalidateCache` deletes it, leaving issuer lookups stale for up to five minutes. Add an invalidation or generation check so an in-flight refresh cannot overwrite a newer write.

**Problem:** The caching logic has a race condition where a read operation that began before a cache invalidation can put stale data back into the cache after the invalidation.

**Suggested comment:** There's a race condition where an in-flight read can re-cache stale data after an invalidation has occurred. To prevent this, please add a check (like an invalidation counter or generation number) to ensure a stale refresh cannot overwrite a newer write.

### Example 5 (`packages/cli/src/modules/agents/repositories/agent-execution-thread.repository.ts`)
```diff
@@ -42,6 +42,11 @@ export class AgentExecutionThreadRepository extends BaseRepository<AgentExecutio
 		super(AgentExecutionThread, dataSource.manager, transactionRunner);
 	}
 
+	async findThreadIdsForAgent(agentId: string): Promise<string[]> {
```
Reviewer comment:
> P2: `findThreadIdsForAgent` takes a snapshot of the agent's thread IDs, but `deleteConversationMemoryForAgent` runs while executions can still be writing to SDK memory: `AgentsService.delete()` calls the memory cleanup before `agentRepository.remove()` and only calls `stopDeletedAgentTasks` after the agent row is gone. A session that is mid-turn during the delete can recreate `agents_threads`/`agents_messages` rows for a thread ID after this snapshot was taken (or create a new thread entirely), ...

**Problem:** A race condition during agent deletion can lead to orphaned data. The process reads a list of thread IDs to delete, but new threads can be created before the agent itself is deleted, leaving the new data behind.

**Suggested comment:** There is a race condition here where new threads can be created for an agent after their IDs have been collected for deletion but before the agent is fully removed. This can lead to orphaned data. Please ensure that no new threads can be created while the deletion process is underway.

## Evidence
Raised 308 times across 115 PRs (30 by people, 278 by AI reviewers). Example: PR #40118, packages/cli/src/modules/agents/repositories/agent-background-job.repository.ts.

Most repeated patterns:
- Concurrency and state management bugs in job processing: 15 comments across 5 PRs
- Incorrect handling of distributed system leases: 10 comments across 5 PRs
- Incorrect Budget Calculation and Enforcement Logic: 5 comments across 2 PRs
