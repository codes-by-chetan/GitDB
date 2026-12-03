# TASK-046: Write Metadata Unit Tests & 1k–10k Traversal Benchmarks

- **Status:** Pending
- **User Story:** [US-013](./US-013-bounded-metadata-and-change-detection.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-045`
- **Target Files:** `packages/core/tests/repository-state.test.ts`, `tests/unit/metadata-benchmark.test.ts`

---

## Objective
Verify metadata memory bounds, zero-diff fast path, selective subtree invalidation, and traversal overhead at 1k–10k document scale.

## Detailed Implementation Steps
1. Unit test `BoundedMetadataIndex` byte cap, LRU eviction, binary digest round-trip, and dynamic resize.
2. Unit test `reconcileWithRemote()`: unchanged HEAD = 0 tree calls; 1 file changed across 256 buckets descends only into 1 bucket and invalidates only 1 cached doc.
3. Benchmark 1k and 10k tracked entries in `BoundedMetadataIndex` measuring actual RSS/heap delta and recording results.
