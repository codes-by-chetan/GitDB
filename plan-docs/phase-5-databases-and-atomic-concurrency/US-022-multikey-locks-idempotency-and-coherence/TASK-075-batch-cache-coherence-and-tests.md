# TASK-075: Wire Batch Cache/Metadata Coherence & Concurrency Stress Tests

- **Status:** Pending
- **User Story:** [US-022](./US-022-multikey-locks-idempotency-and-coherence.md)
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Blocked By:** `TASK-073`, `TASK-074`
- **Target Files:** `packages/core/src/engine.ts`, `packages/core/src/repository-state/tracker.ts`, `tests/integration/concurrency-batch.test.ts`

---

## Objective
Ensure `Buffer` LRU cache, `RepositoryStateTracker`, and `verify-head` reads stay consistent after atomic multi-file commits and concurrent mutations.

## Detailed Implementation Steps
1. Update `RepositoryStateTracker.recordLocalBatchCommit(batchResult)` to update `blobIndex`, `observedCommitSha`, and `observedRootTreeSha` across all `put` & `delete` paths in one pass.
2. Wire `Buffer` LRU `set` / `invalidate` cleanly across all paths touched in `executeBatch` (only caching clean documents, never unbounded raw index metadata unless bounded under `maxMetadataBytes`).
3. Implement `verify-head` freshness check mode in `GitDBEngine.getDocument`: compare remote ref commit SHA (rate-aware / lightweight) when policy is `'verify-head'` so external GitHub edits invalidate stale LRU hits on read.

## Test Plan
- High-concurrency integration test (`Promise.all` bursts across overlapping/non-overlapping documents + external GitHub mutation simulation under `'verify-head'`) verifying zero lost updates, zero corrupted cache entries, and bounded RSS.
