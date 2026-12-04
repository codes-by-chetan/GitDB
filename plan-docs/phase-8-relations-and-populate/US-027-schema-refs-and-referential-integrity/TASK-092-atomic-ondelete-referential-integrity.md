# TASK-092: Enforce Atomic Delete-Time `restrict`, `cascade` & `setNull` Integrity

- **Status:** Pending
- **User Story:** [US-027](./US-027-schema-refs-and-referential-integrity.md)
- **Phase:** Phase 8 — Relations, Referential Integrity & Bounded Hydration
- **Blocked By:** `TASK-091`
- **Target Files:** `packages/core/src/relations/delete-planner.ts`, `packages/core/src/engine.ts`, `packages/core/src/storage/repo-files.ts`

---

## Objective
Execute relation integrity policies atomically when deleting a parent document while protecting memory and GitHub rate limits via bounded cascade caps.

## Detailed Implementation Steps
1. Add `maxCascadeDocs` (default `50`) and `maxCascadeDepth` (default `3`) settings to `.gitdb/settings.json` (`ServerLimitsSettings`).
2. When `GitDBEngine.deleteDocument(db, col, id)` runs:
   - Read parent's reverse-reference index inside lock -> inspect referencing collections & schemas' `onDelete` policies.
   - **`restrict`:** If any child exists under a `restrict` relation, abort immediately with `409 REFERENTIAL_INTEGRITY_CONFLICT`.
   - **`setNull`:** Read referencing child docs cleanly inside `withLocks`, set single `ref` field to `null` (or remove `id` from array ref), re-validate schema, update child doc + reverse index in the atomic `applyBatch`.
   - **`cascade`:** Recursively gather dependent children up to `maxCascadeDepth` & `maxCascadeDocs` (rejecting cleanly with `409` / `422` `CASCADE_LIMIT_EXCEEDED` if exceeded rather than risking partial state), include all child deletions + their unique/secondary index marker deletions + reverse-index cleanup in a single atomic `applyBatch`!

## Test Plan
- Integration tests across `github-api` & `local-git`: verify `restrict` blocks delete (`409`), `setNull` clears child pointer cleanly, `cascade` deletes parent + grandchildren + frees children's unique keys in ONE Git commit, and exceeding `maxCascadeDocs` aborts cleanly with zero deletes.
