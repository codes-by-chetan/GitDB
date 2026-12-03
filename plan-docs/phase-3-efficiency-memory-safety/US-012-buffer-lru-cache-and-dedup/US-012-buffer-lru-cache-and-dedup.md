# US-012: Buffer-Backed LRU Cache & In-Flight Read Deduplication

- **Status:** Pending
- **Phase:** Phase 3 — Efficiency, Memory Management & Operational Safety
- **Priority:** High (Wave 3/5 — Track C, parallelizable with Phase 2)
- **Blocked By:** `US-005`
- **Unblocks:** `US-013`, `US-014`
- **Parallelizable With:** `US-006`, `US-008`, `US-009`, `US-010`, `US-015`
- **Package:** `packages/core` (`packages/core/src/cache/`)

---

## User Story

> **As the** GitDB engine running within strict RAM ceilings (`512`, `800`, `2042` MB),  
> **I want** a serialized `Buffer`-backed LRU cache with exact byte accounting, freshness controls, and concurrent read deduplication,  
> **So that** GitHub API calls stay low and cache RAM consumption never silently balloons via V8 parsed-object overhead.

---

## Context & Spec Traceability
- [Section 9.1–9.2 — Cache, byte accounting & read behavior](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L376-L408)
- [Section 22 — Phase 3](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L762-L768)

---

## Acceptance Criteria
1. Primary LRU stores serialized UTF-8 `Buffer` payloads keyed by `<repo>:<branch>:<path>` and accounts for exact `Buffer.byteLength` + entry overhead (optional hot parsed-object tier strictly capped ≤5–10% of cache budget).
2. `setMaxBytes(newMaxBytes)` resizes dynamically at runtime and immediately evicts LRU entries when shrinking under memory pressure or shared-host throttling.
3. Configurable freshness policy supports bounded TTL, manual refresh (`bypassCache`), and optional remote HEAD verification; known writes/deletes immediately update or invalidate affected keys.
4. Concurrent cache-miss reads for the same key share one provider fetch (`singleflight`) and safely handle aborts/errors without poisoning subsequent callers.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-041` | Implement UTF-8 `Buffer`-backed LRU cache with dynamic resize | Pending | `packages/core/src/cache/document-lru.ts` | [TASK-041](./TASK-041-buffer-lru-cache-implementation.md) |
| `TASK-042` | Implement cache freshness policy and write/delete invalidation | Pending | `packages/core/src/cache/freshness.ts` | [TASK-042](./TASK-042-cache-freshness-and-invalidation.md) |
| `TASK-043` | Implement concurrent in-flight read deduplication and tests | Pending | `packages/core/src/cache/singleflight.ts`, `packages/core/tests/cache.test.ts` | [TASK-043](./TASK-043-inflight-read-deduplication-and-tests.md) |
