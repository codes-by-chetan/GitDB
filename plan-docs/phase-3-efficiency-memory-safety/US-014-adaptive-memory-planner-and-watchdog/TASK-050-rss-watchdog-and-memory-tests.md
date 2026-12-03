# TASK-050: Implement RSS Pressure Watchdog & Memory Stress Tests

- **Status:** Pending
- **User Story:** [US-014](./US-014-adaptive-memory-planner-and-watchdog.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-048`, `TASK-049`
- **Target Files:** `packages/core/src/memory/watchdog.ts`, `apps/server/src/middleware/memory-guard.ts`, `packages/core/tests/memory.test.ts`

---

## Objective
Add an active RSS/V8 pressure watchdog that sheds load gracefully before OS OOM kills occur, and prove behavior across 512 MB, 800 MB, 2042 MB, and shared-host scenarios.

## Detailed Implementation Steps
1. Run watchdog sampler every `1–2s` (lightweight non-blocking check):
   - **Normal (`<85%` of `effectiveCeilingMb`):** allow normal reads, writes, caching, and background sync.
   - **Soft Pressure (`85%–92%`):** immediately trim `DocumentLRU` and `BoundedMetadataIndex` by configurable step (e.g., 30%), pause background tree refresh/fetch jobs, increment `memory_pressure_evictions_total`, and log warning once per transition.
   - **Critical Pressure (`>=92%`):** purge non-essential caches to minimum floor, defer spawning child `git` processes, and shed non-essential read traffic in Fastify middleware with `503 Service Unavailable` + `Retry-After` (while preserving `/health/live`, `/admin/system/memory`, and in-flight coordinator drain!).
2. Write comprehensive tests:
   - Probe mocks: 512 MB Docker cgroup v2 on 64 GB host (`hardwareCeilingMb === 512`, NOT 64 GB!), Linux `/proc/meminfo` `MemAvailable`, shared VM neighbor spike (`availableHeadroomMb` drops from 1500 MB to 400 MB -> `effectiveCeilingMb` shrinks immediately below `userCapMb=2042`, recovers only after cooldown hysteresis).
   - Launcher test: worker spawned with expected `--max-old-space-size` for `constrained` (512) and `capped` (`800`, `2042`).
   - Watchdog test: simulated 85% and 92% RSS triggers cache eviction and `503` shedding.
