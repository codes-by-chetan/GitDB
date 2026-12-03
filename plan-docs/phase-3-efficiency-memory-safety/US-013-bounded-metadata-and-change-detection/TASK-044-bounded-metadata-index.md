# TASK-044: Implement `BoundedMetadataIndex` with Compact Binary SHAs

- **Status:** Pending
- **User Story:** [US-013](./US-013-bounded-metadata-and-change-detection.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `US-012`
- **Target Files:** `packages/core/src/repository-state/bounded-index.ts`

---

## Objective
Implement a deterministic LRU metadata store for `treeShas` and `blobShas` that strictly respects memory caps even across 10k–100k+ documents.

## Detailed Implementation Steps
1. Store 40-char hex SHA-1 (or 64-char SHA-256) digests as compact `Uint8Array` (20 bytes) or packed slab/Buffer entries to cut V8 string allocation overhead.
2. Implement `BoundedMetadataIndex`:
   - Methods: `getSha(path)`, `setSha(path, hexSha)`, `deletePrefix(prefix)`, `resize(maxBytes)`, `trimToRatio(ratio)`.
   - Exact byte accounting including key string bytes + 20-byte digest + LRU node overhead.
3. Expose `getStats()`: `{ bytes, maxBytes, entries, evictions }`.
