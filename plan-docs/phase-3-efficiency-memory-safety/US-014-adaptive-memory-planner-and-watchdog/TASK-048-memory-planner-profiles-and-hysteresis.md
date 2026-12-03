# TASK-048: Implement `MemoryPlanner` Profiles, Anti-Thrashing & Partitions

- **Status:** Pending
- **User Story:** [US-014](./US-014-adaptive-memory-planner-and-watchdog.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-047`
- **Target Files:** `packages/core/src/memory/planner.ts`

---

## Objective
Compute and dynamically update memory partition budgets for `constrained` (default 512 MB), `auto`, and `capped` profiles with shared-service protection and anti-thrashing hysteresis.

## Detailed Implementation Steps
1. Validate configuration:
   - `mode`: `'constrained' | 'auto' | 'capped'` (default `'constrained'`).
   - `userCapMb`: required when `mode === 'capped'`, bounded above safe minimum floor (e.g. `>= 256` MB; reject invalid values with `ConfigurationError`).
2. Compute effective ceiling per probe cycle:
   - `profileCapMb = mode === 'constrained' ? 512 : mode === 'capped' ? userCapMb : Infinity`.
   - `osAndSiblingReserveMb`: configurable margin (e.g. `max(128, Math.round(hardwareCeilingMb * 0.15))`, bounded reasonably for 512 MB hosts).
   - `hostShareMb = selfRssMb + Math.max(0, availableHeadroomMb - osAndSiblingReserveMb)`.
   - `effectiveCeilingMb = Math.max(MIN_FLOOR_MB, Math.min(profileCapMb, hardwareCeilingMb, hostShareMb))`.
3. **Hysteresis:**
   - If `newEffectiveCeilingMb < currentEffectiveCeilingMb`: apply shrinkage **immediately** and resize `DocumentLRU` + `BoundedMetadataIndex`.
   - If `newEffectiveCeilingMb > currentEffectiveCeilingMb`: require sustained headroom above threshold across a cooldown window (default `45s`) and step upward smoothly (only within startup worker V8 ceiling; mark `restartRequired = true` if `targetV8HeapMb > workerHeapLimitMb`).
4. **Partitioning (~82% working target of `effectiveCeilingMb`):**
   - `baselineMb` (fixed ~128 MB floor, scaling modestly for large heaps)
   - `gitReserveMb` (0 in `github-api`, >=96–192 MB when `local-git` is active/activating, plus computed `pack.windowMemory`, `pack.packSizeLimit`, `core.deltaBaseCacheLimit`)
   - `buffersMb` (concurrency & queue limits)
   - Remaining allocatable budget split e.g. ~75% `DocumentLRU` (~128 MB at 512 MB ceiling!) and ~25% `BoundedMetadataIndex`.
