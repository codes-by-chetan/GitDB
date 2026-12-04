# US-027: Schema References (`ref`), Existence Checks & Atomic `onDelete`

- **Status:** Pending
- **Phase:** Phase 8 — Relations, Referential Integrity & Bounded Hydration
- **Priority:** High (Wave 11 — Track B)
- **Blocked By:** `US-022`, `US-023`, `US-026`
- **Unblocks:** `US-028`, `US-029`
- **Parallelizable With:** `US-026`, `US-031`
- **Packages / Apps:** `packages/schema`, `packages/core`, `apps/server`

---

## User Story

> **As a** developer modeling related collections (such as `app_notes.ownerId -> app_users._id`),  
> **I want** declarative schema `ref` fields with write-time target validation and configurable atomic `onDelete` integrity (`restrict` | `cascade` | `setNull`),  
> **So that** orphan documents and broken foreign keys cannot silently accumulate in my database.

---

## Context & Design Notes
- Referential integrity commits reverse-reference index entries inside `.gitdb/databases/<db>/relations/<targetCollection>/<shard>/<parentId>.json` in the exact same atomic `applyBatch` commit as child creations/updates/deletes.
- Multi-key lock ordering (`withLocks([parentLock, childLock, ...])`) eliminates concurrent delete-vs-reference races cleanly.
- `onDelete: 'cascade'` enforces explicit per-commit batch caps (`maxCascadeDocs`, e.g., 50–100 docs) so deep/wide cascades never exceed GitHub tree payload limits or server RAM limits.

---

## Acceptance Criteria
1. `@gitdb/schema` supports `ref: '<collection>' | { database?: string, collection: string }` and `onDelete?: 'restrict' | 'cascade' | 'setNull'` (default `'restrict'`) on string / ObjectId array fields.
2. Creating or updating a referencing field verifies target document existence (`422 INVALID_REFERENCE` if missing) under ordered parent/child locks.
3. Reverse-reference indexes update atomically inside `applyBatch`.
4. Deleting a referenced parent enforces each child collection's `onDelete` policy atomically (`restrict` -> `409 REFERENTIAL_INTEGRITY_CONFLICT`; `cascade` -> bounded atomic batch delete; `setNull` -> null/remove field atomically in child documents).

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-089` | Add `ref` and `onDelete` relation declarations in `@gitdb/schema` | Pending | `packages/schema/src/schema.ts`, `validator.ts` | [TASK-089](./TASK-089-schema-ref-declarations.md) |
| `TASK-090` | Implement deterministic reverse-reference index layout in `.gitdb/` | Pending | `packages/core/src/relations/`, `packages/schema/src/paths.ts` | [TASK-090](./TASK-090-reverse-reference-index.md) |
| `TASK-091` | Enforce write-time `ref` existence & ordered parent/child locks | Pending | `packages/core/src/engine.ts`, `packages/core/src/errors/` | [TASK-091](./TASK-091-write-time-ref-validation.md) |
| `TASK-092` | Enforce atomic delete-time `restrict`, `cascade`, and `setNull` integrity | Pending | `packages/core/src/relations/`, `packages/core/src/engine.ts`, `apps/server/` | [TASK-092](./TASK-092-atomic-ondelete-referential-integrity.md) |
