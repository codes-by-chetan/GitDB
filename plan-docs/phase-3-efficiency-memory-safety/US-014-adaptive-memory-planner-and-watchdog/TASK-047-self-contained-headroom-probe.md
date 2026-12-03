# TASK-047: Implement Self-Contained OS & Cgroup `HeadroomProbe`

- **Status:** Pending
- **User Story:** [US-014](./US-014-adaptive-memory-planner-and-watchdog.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `US-012`, `US-013`
- **Target Files:** `packages/core/src/memory/headroom-probe.ts`

---

## Objective
Measure true container/VM hardware ceiling and live available memory headroom directly from Node/OS kernel primitives without reading any external Docker configuration.

## Detailed Implementation Steps
1. Inject filesystem/OS readers behind clean test seams (`ProbeEnv`) so all Linux cgroup v1/v2, macOS, and Windows paths are unit-testable.
2. **Detect `hardwareCeilingMb`:**
   - Check `process.constrainedMemory()` (if available and finite).
   - Check cgroup v2 (`/sys/fs/cgroup/memory.max`, ignoring `'max'`; read `/sys/fs/cgroup/memory.current`).
   - Check cgroup v1 (`/sys/fs/cgroup/memory/memory.limit_in_bytes`, ignoring kernel sentinel values >= `os.totalmem()`; read `memory.usage_in_bytes`).
   - Take `min(constrainedMemory, cgroupLimit, os.totalmem())`.
3. **Detect `availableHeadroomMb`:**
   - If cgroup-constrained: `max(0, cgroupLimit - cgroupCurrent)` (and still bound by host `MemAvailable` so an overcommitted host doesn't mislead!).
   - Otherwise on Linux: parse `MemAvailable:` from `/proc/meminfo`.
   - Fallback (Windows/macOS): `os.freemem()`.
4. Sample process stats (`process.memoryUsage()` -> `rss`, `heapUsed`, `external`, `arrayBuffers`; `v8.getHeapStatistics().heap_size_limit`; `os.availableParallelism()`).
