# TASK-086: Implement Bounded Secondary Index Buckets in `packages/core`

- **Status:** Pending
- **User Story:** [US-026](./US-026-secondary-indexes-and-lookups.md)
- **Phase:** Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
- **Blocked By:** `US-025`
- **Target Files:** `packages/core/src/indexes/secondary-index.ts`, `packages/core/src/engine.ts`, `packages/core/tests/`

---

## Objective
Support fast equality lookups on non-unique fields (`role`, `status`, `tag`, `ownerId`) without full-collection tree traversal while bounding individual index file sizes under 512 MB / 1 MB GitHub file constraints.

## Detailed Implementation Steps
1. Design sharded bucket format `.gitdb/databases/<db>/indexes/<col>/idx_<name>/<shard>/<valueHash>_<page>.json` storing bounded sorted arrays of `{ _id, updatedAt }` (e.g., max 500 IDs per bucket page before spilling to page N+1, tracked in bucket manifest).
2. Wire atomic bucket additions/removals into `GitDBEngine` via `applyBatch` + `withLocks` when creating, updating indexed fields, or deleting documents.
3. Extend `TASK-085`'s `rebuildIndexes` to rebuild both unique and secondary index buckets cleanly.

## Test Plan
- Unit + engine tests: inserting/updating/deleting 600 docs across mixed secondary key values -> bucket pagination spills safely across pages, indexed lookup returns exact `_id` set cleanly without `listPaths()`.
