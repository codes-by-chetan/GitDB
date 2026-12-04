# US-025: Single-Field, Compound & Sparse Unique Constraints

- **Status:** Pending
- **Phase:** Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
- **Priority:** Critical (Wave 10 — Track B)
- **Blocked By:** `US-020`, `US-022`, `US-023`
- **Unblocks:** `US-026`
- **Parallelizable With:** `US-024`, `US-031`
- **Packages / Apps:** `packages/schema`, `packages/core`, `apps/server`

---

## User Story

> **As a** developer modeling unique identities in GitDB (such as user `email`, `username`, or `[tenantId, slug]`),  
> **I want** single-field, compound, sparse, and case-insensitive `unique` constraints enforced atomically inside GitDB commits,  
> **So that** concurrent signups or updates can never produce duplicate records or split-brain index states.

---

## Context & Design Notes
- Unlike full-collection `list()` scans (which suffer TOCTOU races and `O(N)` GitHub quota overhead), deterministic reservation blobs under `.gitdb/databases/<db>/indexes/<collection>/<indexName>/<shard>/<keyHash>.json` commit in the **exact same Git commit SHA** as the document via `StorageProvider.applyBatch` (`US-021`) under `KeyedAsyncLockManager.withLocks(...)` (`US-022`).
- Sharding index marker blobs (`sha256-prefix-1x2`) preserves GitHub's 1,000-files-per-directory scaling ceiling cleanly.
- If a unique marker blob already exists (`{ kind: 'absent' }` fails), GitDB rolls back before advancing HEAD and returns HTTP `409 UNIQUE_CONSTRAINT_VIOLATION` with structured field/index conflict metadata.

---

## Acceptance Criteria
1. `@gitdb/schema` supports field-level `unique: true` (`caseInsensitive`, `sparse`) and compound `schema.index(fields, { unique: true, sparse?, caseInsensitive?, name? })`, persisted cleanly in `.gitdb/databases/<db>/schemas/*.json`.
2. Creating, updating, or deleting a document atomically creates, swaps, or deletes its unique index marker blobs in the same Git commit via `applyBatch`.
3. Concurrent duplicate writes to the same unique value serialize safely and deterministically reject losers with `409 UNIQUE_CONSTRAINT_VIOLATION`.
4. Admin/engine provides duplicate dry-run verification and index rebuild tooling for collections that already have documents before a unique index is added.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-082` | Add unique & compound index schema syntax in `@gitdb/schema` | Pending | `packages/schema/src/schema.ts`, `packages/schema/tests/` | [TASK-082](./TASK-082-schema-unique-and-compound-indexes.md) |
| `TASK-083` | Implement deterministic unique key hashing & sharded index path derivation | Pending | `packages/core/src/indexes/`, `packages/schema/src/paths.ts` | [TASK-083](./TASK-083-unique-index-blob-layout.md) |
| `TASK-084` | Enforce atomic unique constraints across create, patch, replace & delete | Pending | `packages/core/src/engine.ts`, `packages/core/src/errors/` | [TASK-084](./TASK-084-atomic-unique-enforcement-in-engine.md) |
| `TASK-085` | Implement duplicate dry-run scanner & index rebuild/repair endpoints | Pending | `packages/core/src/indexes/`, `apps/server/src/routes/admin-collections.ts` | [TASK-085](./TASK-085-index-rebuild-and-duplicate-check.md) |
