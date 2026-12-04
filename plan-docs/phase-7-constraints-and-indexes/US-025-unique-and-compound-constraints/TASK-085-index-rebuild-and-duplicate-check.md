# TASK-085: Implement Duplicate Pre-Check & Index Rebuild/Repair Endpoints

- **Status:** Pending
- **User Story:** [US-025](./US-025-unique-and-compound-constraints.md)
- **Phase:** Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
- **Blocked By:** `TASK-084`
- **Target Files:** `packages/core/src/indexes/rebuild.ts`, `apps/server/src/routes/admin-collections.ts`

---

## Objective
Enable operators to detect existing duplicate data before enabling a unique constraint and rebuild or repair index blobs safely across legacy documents.

## Detailed Implementation Steps
1. Add `POST /admin/databases/:db/collections/:collection/indexes/rebuild` (and dry-run mode `?dryRun=true`) streaming through bounded pages under `RepoCommitCoordinator` + `MemoryPlanner` limits:
   - Scan documents -> detect duplicates (`409` with colliding `_id`s on dryRun or apply) -> clear stale orphaned marker blobs & write missing index blobs via bounded chunked `applyBatch` commits (`maxBatchOps`).
2. Gate enabling a new `unique` index on a non-empty collection cleanly: run duplicate check first (or require explicit rebuild call) so corrupted unique schemas aren't silently saved over duplicate historical documents.

## Test Plan
- Integration tests inserting legacy unconstrained duplicate docs -> attempting to add unique schema reports exact duplicates (`409`) -> cleaning duplicate + running `rebuild` builds index markers cleanly so unique lookups work immediately.
