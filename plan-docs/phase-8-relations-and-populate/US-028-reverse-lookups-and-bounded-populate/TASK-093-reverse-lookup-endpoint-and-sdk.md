# TASK-093: Implement `findByRef` Reverse-Reference Listing Endpoint & SDK Method

- **Status:** Pending
- **User Story:** [US-028](./US-028-reverse-lookups-and-bounded-populate.md)
- **Phase:** Phase 8 — Relations, Referential Integrity & Bounded Hydration
- **Blocked By:** `US-027`
- **Target Files:** `packages/core/src/engine.ts`, `apps/server/src/routes/documents.ts`, `packages/client/src/model.ts`

---

## Objective
Query referencing child documents for a given parent ID in `O(1)` using the reverse-reference index with cursor pagination.

## Detailed Implementation Steps
1. Add `GitDBEngine.listReferencingDocuments(db, targetCol, parentId, childCol, options)` reading reverse-reference index pages and returning paginated `_id`/path refs (plus optional `includeValues`).
2. Add `GET /api/v1/databases/:db/collections/:collection/documents/:id/references/:childCollection` (checking `documents:read` on *both* target and child collections!).
3. Add `Model.findByRef(field, parentId, options?)` in `@gitdb/client`.

## Test Plan
- Integration & permission tests: querying children of parent `A` returns only `A`'s children without walking unrelated parent docs; missing `documents:read` on `childCollection` returns `403`.
