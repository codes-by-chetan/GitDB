# TASK-049: Implement `launcher.ts` V8 `--max-old-space-size` Supervisor & Respawn

- **Status:** Pending
- **User Story:** [US-014](./US-014-adaptive-memory-planner-and-watchdog.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-048`
- **Target Files:** `apps/server/src/launcher.ts`, `apps/server/package.json`

---

## Objective
Guarantee V8's boot-time `--max-old-space-size` aligns with the configured memory ceiling (`512`, `800`, `2042` MB, or `auto`) so V8 triggers GC instead of silently expanding RSS past the cap.

## Detailed Implementation Steps
1. Make `dist/launcher.js` the primary `start` entrypoint (`main.js` acts as the worker; keep direct `main.js` execution functional for tests/dev with fallback warning if V8 limit differs).
2. At boot, `launcher.ts` reads env (`GITDB_MEMORY_MODE`, `GITDB_MEMORY_CAP_MB`) and optionally persisted `GITDB_DATA_DIR` settings, runs `HeadroomProbe`, computes `workerMaxOldSpaceMb = clamp(effectiveStartupCapMb - nativeAndGitReserveMb, 192, maxAllowed)`, and spawns `main.js` via `child_process.fork` / `spawn` with `--max-old-space-size=<workerMaxOldSpaceMb>`.
3. Forward `SIGTERM` / `SIGINT` cleanly to the worker and propagate its exit code without leaving zombie workers.
4. Support controlled respawn signal (IPC message `{ type: 'respawn-for-memory', newCapMb }`): when Admin UI raises `userCapMb` above current worker V8 limit and operator confirms restart (or auto-respawn enabled), worker runs Section 14 graceful drain, exits with dedicated restart code (or signals parent), and `launcher.ts` immediately starts a new worker with the updated `--max-old-space-size`.
5. Note: when shared-service contention shrinks budgets *below* `userCapMb`, no restart occurs—`MemoryPlanner` scales live!
