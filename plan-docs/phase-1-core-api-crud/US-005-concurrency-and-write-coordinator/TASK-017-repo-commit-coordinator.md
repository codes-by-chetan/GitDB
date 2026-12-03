# TASK-017: Implement Single-Repository Commit Coordinator

- **Status:** Pending
- **User Story:** [US-005](./US-005-concurrency-and-write-coordinator.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-016`
- **Target Files:** `packages/core/src/concurrency/repo-coordinator.ts`, `packages/core/tests/repo-coordinator.test.ts`

---

## Objective
Serialize all branch-mutating Git operations (document creates/updates/deletes AND `.gitdb/*` config/schema/auth commits) through one repository coordinator with bounded queue depth and graceful drain support.

## Detailed Implementation Steps
1. Implement `RepoCommitCoordinator`:
   - Maintains single FIFO queue (serialized concurrency = `1`) for branch-mutating commits.
   - Enforces `maxQueueDepth` (from `MemoryPlanner` / config) — rejects overflow immediately with `503 ServiceUnavailableError` (`Retry-After`) instead of letting memory grow unbounded.
   - Enforces `acquireTimeoutMs` and supports `beginDrain(deadlineMs)` rejecting new enqueues while awaiting in-flight commit completion up to deadline.
   - Logs correlation `operationId` + resulting `commitSha` without logging document contents or secrets.
2. Expose `getStats()`: `{ inFlight, queueLength, totalCompleted, totalFailed }`.

## Test Plan
- Verify concurrent writes to *different* documents are serialized cleanly in order.
- Verify queue overflow returns `ServiceUnavailableError` immediately.
- Verify `beginDrain()` stops new writes while letting accepted in-flight writes finish.
