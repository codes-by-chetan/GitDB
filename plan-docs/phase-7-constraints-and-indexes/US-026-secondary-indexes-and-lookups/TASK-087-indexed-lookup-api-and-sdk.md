# TASK-087: Add O(1) Unique & Indexed Lookup API & SDK Support

- **Status:** Pending
- **User Story:** [US-026](./US-026-secondary-indexes-and-lookups.md)
- **Phase:** Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
- **Blocked By:** `TASK-086`
- **Target Files:** `apps/server/src/routes/documents.ts`, `packages/core/src/engine.ts`, `packages/client/src/model.ts`

---

## Objective
Expose fast REST and SDK endpoints resolving unique or indexed key values directly to document records with `ETag` headers and LRU cache hits.

## Detailed Implementation Steps
1. Add `GitDBEngine.findByUniqueKey(db, collection, keyFields)` resolving marker blob SHA -> `_id` -> `getDocument()` (verifying document field value matches canonical key to guard against external stale edits!).
2. Add `POST /api/v1/databases/:db/collections/:collection/lookup` (plus `/api/v1/collections/:collection/lookup`) supporting exact unique lookup (`uniqueOnly: true`) and paginated indexed key lookup (`cursor`, `limit`).
3. Add `Model.findByUnique(keyFields)` in `@gitdb/client` returning `DocumentRecord<T> | null` with `ETag` revision preserved cleanly.

## Test Plan
- Integration tests measuring GitHub HTTP call count during `findByUnique` (confirming <= 2 GETs cold and 0 GETs cached vs full `list` scans), plus `404` and stale-marker self-healing tests.
