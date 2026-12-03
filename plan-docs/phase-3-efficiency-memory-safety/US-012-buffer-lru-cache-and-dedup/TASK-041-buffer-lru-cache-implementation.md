# TASK-041: Implement UTF-8 `Buffer`-Backed LRU Cache with Dynamic Resize

- **Status:** Done
- **User Story:** [US-012](./US-012-buffer-lru-cache-and-dedup.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `US-005`
- **Target Files:** `packages/core/src/cache/document-lru.ts`

---

## Objective
Build a deterministic, exact-byte-tracked LRU cache storing UTF-8 `Buffer` payloads to eliminate 3Ã—–5Ã— V8 parsed-object heap amplification.

## Detailed Implementation Steps
1. Define entry structure: `{ key, payload: Buffer, revision: string, observedCommitSha?: string, byteSize: number, storedAt: number, lastObservedAt: number }`.
2. Account `entryCost = payload.byteLength + FIXED_ENTRY_OVERHEAD_BYTES` (e.g. 128 bytes for key string + map node) so total `currentBytes` strictly matches budget.
3. Implement `O(1)` doubly-linked list or JS `Map` insertion-order LRU supporting:
   - `get(key)` -> parses JSON defensively on hit (or pulls from optional â‰¤5–10% hot parsed cache if enabled) and promotes MRU.
   - `set(key, doc, revision, meta)` -> rejects single entries larger than `maxEntryBytes` (e.g. >10% of cache budget) so one huge document doesn't flush the whole cache.
   - `resize(newMaxBytes)` -> immediately evicts LRU tail until `currentBytes <= newMaxBytes`.
   - `trimToRatio(ratio)` -> called by RSS watchdog during soft memory pressure (e.g. trim 25–50%).
4. Expose metrics: `hits`, `misses`, `evictions`, `pressureEvictions`, `currentBytes`, `entryCount`, `maxBytes`.
