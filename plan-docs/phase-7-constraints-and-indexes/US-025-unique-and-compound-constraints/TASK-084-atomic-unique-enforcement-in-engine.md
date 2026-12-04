# TASK-084: Enforce Atomic Unique Constraints in `GitDBEngine`

- **Status:** Pending
- **User Story:** [US-025](./US-025-unique-and-compound-constraints.md)
- **Phase:** Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
- **Blocked By:** `US-022`, `TASK-083`
- **Target Files:** `packages/core/src/engine.ts`, `packages/core/src/errors/domain-error.ts`, `packages/core/src/errors/http-mapper.ts`

---

## Objective
Wire unique constraint verification and reservation-blob mutations directly into `createDocument`, `patchDocument`, `replaceDocument`, and `deleteDocument` as atomic multi-file Git commits.

## Detailed Implementation Steps
1. Add `UniqueConstraintError` (HTTP `409`, `code: 'UNIQUE_CONSTRAINT_VIOLATION'`, details `{ collection, indexName, fields }`) in `packages/core/src/errors/`.
2. Update `GitDBEngine`:
   - **On Create:** Compute expected unique lock keys (`uniqueLockKey(db, col, indexName, keyHash)`) + `docLockKey`, acquire via `locks.withLocks(...)`, verify/batch-put doc (`absent`) + all unique marker blobs (`absent`) in a single `provider.applyBatch(...)` commit. Map marker `ConflictError` cleanly to `UniqueConstraintError`.
   - **On Update (`patch`/`replace`):** Diff old indexed tuples vs new normalized tuples inside lock; unchanged index tuples require **zero extra index commits**; changed tuples include `{ delete: oldMarker, expectedRevision }` + `{ put: newMarker, absent }` + `{ put: nextDoc, revision }` inside **one** `applyBatch` commit!
   - **On Delete:** Read document + compute old marker paths -> include `{ delete: docPath }` + `{ delete: markerPath, allowMissing: false }` inside one atomic `applyBatch`.
3. Verify zero performance/quota penalty on collections with no unique indexes (keep fast single-file commit path when batch has only 1 op).

## Test Plan
- Engine + integration tests (both `github-api` and `local-git`): 10 concurrent duplicate creates -> 1 succeeds + 9 receive `409 UNIQUE_CONSTRAINT_VIOLATION`, updating email frees old email so another user can register it, deleting document frees unique key, compound `[tenantId, slug]` blocks same-tenant duplicates while allowing cross-tenant reuse.
