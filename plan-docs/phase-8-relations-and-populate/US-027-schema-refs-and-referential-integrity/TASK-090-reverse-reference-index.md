# TASK-090: Implement Deterministic Reverse-Reference Index Layout

- **Status:** Pending
- **User Story:** [US-027](./US-027-schema-refs-and-referential-integrity.md)
- **Phase:** Phase 8 — Relations, Referential Integrity & Bounded Hydration
- **Blocked By:** `TASK-089`
- **Target Files:** `packages/core/src/relations/reverse-index.ts`, `packages/schema/src/paths.ts`, `packages/core/tests/`

---

## Objective
Track incoming references to each parent document in sharded reverse-index files so delete integrity checks and child lookups (`findByRef`) run in `O(1)` without scanning child collections.

## Detailed Implementation Steps
1. Derive sharded reverse-index path `.gitdb/databases/<db>/relations/<targetCollection>/<sha256(parentId).slice(0,2)}/<parentId>.json` storing `{ parentId, refs: { [sourceKey]: string[] } }` (where `sourceKey` identifies `${sourceDb}.${sourceCol}.${fieldPath}`).
2. Support bounded page overflow manifest if a high-cardinality parent accumulates >500 referencing children.
3. Implement clean batch delta builder computing put/delete entries for reverse-index blobs during child create, update (removing old parent ref when `ownerId` changes and adding new parent ref), and child delete!

## Test Plan
- Core unit tests verifying reverse-index path derivation, add/swap/remove diff correctness (including array refs where duplicate IDs deduplicate cleanly), and overflow manifest handling.
