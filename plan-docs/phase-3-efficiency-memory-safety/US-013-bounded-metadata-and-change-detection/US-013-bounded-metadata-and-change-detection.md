# US-013: Bounded Metadata Index & Hierarchical Change Detection

- **Status:** Pending
- **Phase:** Phase 3 — Efficiency, Memory Management & Operational Safety
- **Priority:** High (Wave 4 — Track B)
- **Blocked By:** `US-004`, `US-012`
- **Unblocks:** `US-014`
- **Parallelizable With:** `US-007`, `US-008`, `US-009`, `US-015`
- **Package:** `packages/core` (`packages/core/src/repository-state/`)

---

## User Story

> **As the** GitDB storage engine,  
> **I want** a byte-bounded `BoundedMetadataIndex` and hierarchical commit/tree/blob SHA change detector,  
> **So that** externally authored GitHub commits invalidate only changed cached files without pulling full repository contents or growing SHA maps unboundedly.

---

## Context & Spec Traceability
- [Section 9.1 — Git identity layers & bounded metadata index](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L376-L396)
- [Section 9.3–9.4 — Multi-file reads & Change detection](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L410-L421)

---

## Acceptance Criteria
1. `BoundedMetadataIndex` tracks `treeShas` and `blobShas` within an explicit byte/entry ceiling driven by `MemoryPlanner` (using compact binary `Buffer`/`Uint8Array` 20-byte SHA digests rather than 40-char strings).
2. Unchanged remote `commitSha` skips all tree/blob diff API requests.
3. On changed `commitSha`, hierarchical tree comparison descends only into subtrees whose `treeSha` changed and invalidates only changed/deleted blob paths in `DocumentLRU`.
4. `putDocument` and `deleteDocument` `commitSha`/`treeSha` results update `observedCommitSha` immediately so self-authored commits don't trigger false external invalidations.
5. Optional GraphQL alias batch-read adapter interface exists cleanly as an opt-in optimization without breaking REST-only setups.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-044` | Implement `BoundedMetadataIndex` with binary SHA storage | Pending | `packages/core/src/repository-state/bounded-index.ts` | [TASK-044](./TASK-044-bounded-metadata-index.md) |
| `TASK-045` | Implement `RepositoryState` tracker and hierarchical diff engine | Pending | `packages/core/src/repository-state/tracker.ts` | [TASK-045](./TASK-045-hierarchical-change-detection-and-graphql-hook.md) |
| `TASK-046` | Write metadata unit tests and 1k–10k traversal benchmarks | Pending | `packages/core/tests/repository-state.test.ts` | [TASK-046](./TASK-046-metadata-unit-and-traversal-tests.md) |
