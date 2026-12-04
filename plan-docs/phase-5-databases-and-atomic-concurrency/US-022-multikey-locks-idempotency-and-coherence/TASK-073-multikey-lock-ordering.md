# TASK-073: Implement Deadlock-Free Multi-Key Locking

- **Status:** Pending
- **User Story:** [US-022](./US-022-multikey-locks-idempotency-and-coherence.md)
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Blocked By:** `US-021`
- **Target Files:** `packages/core/src/concurrency/doc-locks.ts`, `packages/core/tests/concurrency.test.ts`

---

## Objective
Enable safe concurrent operations that span multiple documents, unique-index keys, or parent/child relations without lock-order deadlocks or leaked lock handles.

## Detailed Implementation Steps
1. Add `withLocks(keys: readonly string[], fn, options)` to `KeyedAsyncLockManager`:
   - Deduplicate keys and sort lexicographically (`a.localeCompare(b, 'en')` or standard code-unit `<` ordering) to enforce a strict global acquisition order.
   - Acquire sequentially under shared remaining deadline (`timeoutMs`), rolling back/releasing any previously acquired locks in reverse order inside `catch` / `finally` if acquisition fails or aborts.
2. Standardize hierarchical lock key helpers: `docLockKey(db, col, id)`, `uniqueLockKey(db, col, indexName, keyHash)`, `schemaLockKey(db, col)`.
3. Expose active multi-key lock count metrics cleanly without leaking user key payloads.

## Test Plan
- Unit tests in `packages/core/tests/concurrency.test.ts`: reversed order parallel callers (`['b', 'a']` vs `['a', 'b']`) complete without deadlocking, timeout/abort on second key releases first key cleanly so subsequent callers are unblocked.
