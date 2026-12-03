# TASK-042: Implement Cache Freshness Policy & Write/Delete Invalidation

- **Status:** Pending
- **User Story:** [US-012](./US-012-buffer-lru-cache-and-dedup.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-041`
- **Target Files:** `packages/core/src/cache/freshness.ts`, `packages/core/src/engine.ts`

---

## Objective
Integrate the `Buffer` LRU cleanly into `GitDBEngine` reads/writes with explicit freshness rules so external-edit trade-offs are deterministic and configurable.

## Detailed Implementation Steps
1. Support freshness modes configured in `.gitdb/settings.json`:
   - `bounded-ttl` (default, e.g. 60s TTL; stale entries revalidate via remote HEAD or path fetch)
   - `manual-refresh` (serve cached until explicit refresh/invalidation or background HEAD change detection)
   - `verify-head` (check remote HEAD SHA before serving cached entry — trades 1 lightweight ref check for stronger freshness)
2. Ensure cache keys always include `${owner}/${repo}:${branch}:${collection}/${path}` so branch/repo switches never leak stale data.
3. On successful `create`/`patch`/`replace`, immediately update cache entry with new revision/payload; on `delete` or `409`/`412` conflict, immediately evict affected key.
