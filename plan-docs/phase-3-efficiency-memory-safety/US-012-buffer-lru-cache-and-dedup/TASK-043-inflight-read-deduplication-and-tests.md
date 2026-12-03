# TASK-043: Implement In-Flight Read Deduplication & Cache Tests

- **Status:** Pending
- **User Story:** [US-012](./US-012-buffer-lru-cache-and-dedup.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-041`, `TASK-042`
- **Target Files:** `packages/core/src/cache/singleflight.ts`, `packages/core/tests/cache.test.ts`

---

## Objective
Deduplicate concurrent cache-miss reads for the same path so a traffic spike on an uncached document triggers only one GitHub API request.

## Detailed Implementation Steps
1. Implement `InFlightDeduplicator`:
   - Maps `cacheKey -> Promise<StoredDocument | null>`.
   - Deletes map entry in `finally` regardless of resolve/reject.
   - Ensure individual caller `AbortSignal` unregisters that caller's wait without cancelling the shared underlying fetch while other callers still wait (cancel shared fetch only when all subscribers abort!).
   - Prevent stale in-flight read from re-populating cache if a concurrent write completed while the read was in flight (compare generation/write epoch!).
2. Write unit tests covering LRU eviction order, exact byte budget enforcement, dynamic `resize()`, TTL expiry, write invalidation, and 20-caller concurrent read deduplication + write-race epoch protection.
