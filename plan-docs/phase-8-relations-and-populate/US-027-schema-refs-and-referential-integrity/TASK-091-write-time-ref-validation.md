# TASK-091: Enforce Write-Time `ref` Existence & Ordered Parent/Child Locks

- **Status:** Pending
- **User Story:** [US-027](./US-027-schema-refs-and-referential-integrity.md)
- **Phase:** Phase 8 — Relations, Referential Integrity & Bounded Hydration
- **Blocked By:** `US-022`, `TASK-090`
- **Target Files:** `packages/core/src/engine.ts`, `packages/core/src/errors/domain-error.ts`, `packages/core/src/errors/http-mapper.ts`

---

## Objective
Prevent dangling foreign keys on write (`POST`, `PATCH`, `PUT`) and serialize concurrent parent deletes against child reference writes cleanly.

## Detailed Implementation Steps
1. Add `ReferenceErrorDomain` / `ReferentialIntegrityError` (`422 INVALID_REFERENCE` on missing target parent; `409 REFERENTIAL_INTEGRITY_CONFLICT` on delete block).
2. In `GitDBEngine.createDocument` / `mutateDocument`, collect all non-null `ref` targets from `schema.getRelations()`:
   - Acquire sorted locks across child doc, unique keys, **and all referenced old/new parent docs** (`withLocks(...)`) so a referenced parent cannot be deleted concurrently between validation and commit!
   - Verify each referenced parent document exists via `provider.getDocument(...)` (`LRU` / upstream), failing with `422 INVALID_REFERENCE` if missing.
   - Include updated reverse-reference index mutations inside the atomic `applyBatch` commit alongside the child doc and unique markers.

## Test Plan
- Engine + concurrency integration tests: referencing non-existent parent -> `422`, racing child creation vs parent deletion serializes cleanly so either child succeeds first (`restrict` blocks parent delete) or parent deletes first (child sees `422`).
