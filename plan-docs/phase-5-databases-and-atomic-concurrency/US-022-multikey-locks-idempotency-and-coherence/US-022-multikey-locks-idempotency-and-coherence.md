# US-022: Cross-Document Locking, Durable Idempotency & Coherence

- **Status:** Pending
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Priority:** High (Wave 9 — Track A)
- **Blocked By:** `US-021`
- **Unblocks:** `US-025`, `US-027`
- **Parallelizable With:** `US-023`, `US-032`
- **Packages / Apps:** `packages/core`, `apps/server`, `tests/integration`

---

## User Story

> **As a** GitDB core runtime handling concurrent writes, retries, and constraints,  
> **I want** deadlock-free multi-key locks, restart-survivable idempotency tracking, and atomic batch cache/metadata invalidation,  
> **So that** multi-entity updates, unique key reservations, and retry storms remain linearizable without deadlocks or stale cache reads.

---

## Context & Design Notes
- Currently `KeyedAsyncLockManager` only supports single-key `withLock(key)` and `idempotencyCache` in `GitDBEngine` lives strictly in memory.
- Ordered lock acquisition (`withLocks(keys)` sorted lexicographically & deduplicated) guarantees deadlock freedom whenever transactions/writes span a parent doc, child doc, and constraint/index lock keys.
- Storing bounded recent idempotency records via atomic batch commit (or bounded host-dir + repo checkpoint) with TTL pruning resolves Open Decision #7 safely without unbounded Git growth.

---

## Acceptance Criteria
1. `KeyedAsyncLockManager.withLocks(keys, fn, options)` deduplicates and lexicographically sorts lock keys, acquiring and releasing them in deterministic order with abort/timeout cleanup (releasing acquired locks cleanly if wait #N times out).
2. `Idempotency-Key` deduplication survives bounded restarts (configurable `repo-checkpoint` or host persistent journal + automatic TTL/count cleanup) and reconciles uncertain writes deterministically.
3. Every `BatchCommitResult` updates `Buffer` LRU and `RepositoryStateTracker` across all modified and deleted paths atomically, honoring `verify-head` freshness without returning stale reads immediately after writes.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-073` | Implement sorted deadlock-free multi-key locking in `KeyedAsyncLockManager` | Pending | `packages/core/src/concurrency/doc-locks.ts`, `packages/core/tests/concurrency.test.ts` | [TASK-073](./TASK-073-multikey-lock-ordering.md) |
| `TASK-074` | Implement bounded persistent idempotency & uncertain-write reconciliation | Pending | `packages/core/src/concurrency/`, `packages/core/src/engine.ts` | [TASK-074](./TASK-074-durable-idempotency-store.md) |
| `TASK-075` | Wire atomic batch cache/metadata coherence & concurrency stress tests | Pending | `packages/core/src/engine.ts`, `packages/core/src/repository-state/`, `tests/integration/` | [TASK-075](./TASK-075-batch-cache-coherence-and-tests.md) |
