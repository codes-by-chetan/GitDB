# TASK-016: Implement Per-Document Async Lock Manager

- **Status:** Pending
- **User Story:** [US-005](./US-005-concurrency-and-write-coordinator.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `US-003`
- **Target Files:** `packages/core/src/concurrency/doc-locks.ts`, `packages/core/tests/doc-locks.test.ts`

---

## Objective
Serialize operations targeting the same document key (`<collection>:<id>`) within the server process without deadlocks or leaked lock entries.

## Detailed Implementation Steps
1. Implement `KeyedAsyncLockManager` with FIFO wait queue per key:
   - `withLock<T>(key: string, fn: () => Promise<T>, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<T>`.
   - Reject with `ServiceUnavailableError` / timeout error if lock acquisition exceeds `timeoutMs` (cleaning waiter from queue cleanly so aborted waiters do not block or steal locks later).
   - Always delete empty key queues in `finally` to prevent slow memory leaks across thousands of unique document IDs!
2. Track metrics hooks: `activeLockCount`, `waitingCount`, `lockTimeoutsTotal`.

## Test Plan
- Verify 10 concurrent mutations to the same key execute strictly sequentially (verified via sequence trace).
- Verify mutations on different keys run concurrently.
- Verify exception inside critical section releases the lock for the next waiter and leaves map size at `0`.
- Verify lock wait timeout + `AbortSignal` cleanup.
