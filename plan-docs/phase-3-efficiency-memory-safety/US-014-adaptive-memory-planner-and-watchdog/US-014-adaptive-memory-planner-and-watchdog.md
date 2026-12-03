# US-014: Self-Inspecting Memory Planner, Launcher & RSS Watchdog

- **Status:** Pending
- **Phase:** Phase 3 — Efficiency, Memory Management & Operational Safety
- **Priority:** Critical (Wave 5 — Track C)
- **Blocked By:** `US-012`, `US-013`
- **Unblocks:** `US-016`, `US-017`, `US-018`
- **Parallelizable With:** `US-008`, `US-009`, `US-010`, `US-011`, `US-015`
- **Packages / Apps:** `packages/core/src/memory/`, `apps/server/src/launcher.ts`

---

## User Story

> **As a** GitDB operator deploying on either a 512 MB micro-instance, a dedicated larger VM, or a shared multi-service host,  
> **I want** GitDB to default to 512 MB constrained mode while allowing `auto` headroom detection or a user-locked RAM cap (e.g. `800` or `2042` MB) that still adapts downward to live shared-service headroom without relying on Docker config,  
> **So that** GitDB uses extra memory safely when available and never exceeds its cap or gets OOM-killed under memory contention.

---

## Context & Spec Traceability
- [Section 0.7 — Default 512 MB & adaptive/capped requirement](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L16)
- [Section 9.5 — Adaptive memory management & budget planner](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L422-L455)
- [Section 17.3 — Resource target](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L686-L688)

---

## Acceptance Criteria
1. `HeadroomProbe` inspects `process.constrainedMemory()`, Linux cgroup v1/v2 (`memory.max`, `memory.current`, `memory.limit_in_bytes`, `memory.usage_in_bytes`), `/proc/meminfo` (`MemAvailable`), `os.freemem()`, and `os.totalmem()` directly inside Node with zero Docker config dependency.
2. `MemoryPlanner` defaults to `constrained` (512 MB) and supports `auto` and `capped` (`userCapMb`), computing `hostShareMb = selfRssMb + max(0, availableHeadroomMb - osAndSiblingReserveMb)` and `effectiveCeilingMb = min(profileCapMb, hardwareCeilingMb, hostShareMb)` with immediate shrink + 30–60s expansion hysteresis.
3. `MemoryPlanner` partitions working budgets (~80–85% of `effectiveCeilingMb`) across baseline reserve, `local-git` child-process reserve, request/coordinator buffers, `DocumentLRU`, and `BoundedMetadataIndex`.
4. `launcher.ts` configures worker `--max-old-space-size` at spawn, supports live down-scaling without restart, and handles upward `userCapMb` expansion cleanly via drained self-restart or `restartRequired` status.
5. RSS Pressure Watchdog trims caches at ~85% of `effectiveCeilingMb` and sheds non-essential reads (`503` + `Retry-After`) + defers heavy `git` jobs at ~92%.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-047` | Implement self-contained OS/cgroup `HeadroomProbe` | Pending | `packages/core/src/memory/headroom-probe.ts` | [TASK-047](./TASK-047-self-contained-headroom-probe.md) |
| `TASK-048` | Implement `MemoryPlanner` profiles, anti-thrashing formula, and partitions | Pending | `packages/core/src/memory/planner.ts` | [TASK-048](./TASK-048-memory-planner-profiles-and-hysteresis.md) |
| `TASK-049` | Implement `launcher.ts` V8 `--max-old-space-size` supervisor & respawn | Pending | `apps/server/src/launcher.ts` | [TASK-049](./TASK-049-launcher-v8-heap-and-respawn.md) |
| `TASK-050` | Implement RSS Pressure Watchdog and memory stress tests | Pending | `packages/core/src/memory/watchdog.ts`, `packages/core/tests/memory.test.ts` | [TASK-050](./TASK-050-rss-watchdog-and-memory-tests.md) |
