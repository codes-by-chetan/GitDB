# TASK-033: Implement Admin Memory, Storage Status, Metrics & Logs Routes

- **Status:** Pending
- **User Story:** [US-009](./US-009-admin-control-plane-api.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `TASK-031`
- **Target Files:** `apps/server/src/routes/admin-system.ts`

---

## Objective
Provide the control-plane API routes for memory profile management, storage status, operational metrics, and redacted log viewing.

## Detailed Implementation Steps
1. **`GET /admin/system/memory`**:
   - Returns `{ profile: 'constrained' | 'auto' | 'capped', userCapMb, hardwareCeilingMb, availableHeadroomMb, effectiveCeilingMb, restartRequired, workerHeapLimitMb, currentUsage: { rssMb, heapUsedMb, externalMb }, partitions: { baselineMb, cacheMb, metadataMb, buffersMb, gitReserveMb } }` (backed by static/config provider in Phase 2 and live `MemoryPlanner` once `US-014` completes).
2. **`PUT /admin/settings/memory` & `PUT /admin/settings/general`:**
   - Validates `{ mode: 'constrained' | 'auto' | 'capped', userCapMb? }` (enforcing safe minimum floor >= 256/384 MB and integer bounds) as well as server limits (`maxDocumentBytes`, `maxNestingDepth`, `maxListLimit`, `requireIfMatch`), cache TTL/freshness, rate pacing, and timeouts (`requestTimeoutMs`, `lockWaitTimeoutMs`, `shutdownGraceMs`).
   - Persists updated settings to `.gitdb/settings.json` via `RepoCommitCoordinator`, notifies planner/launcher/engine, and returns updated memory plan + `restartRequired` flag (or initiates graceful respawn if configured).
3. **`GET /admin/storage/status`**: reports `activeMode`, `desiredMode`, repo/branch info, and sync placeholder until Phase 4.
4. **`GET /admin/metrics`** & **`GET /admin/logs`**: exposes JSON metrics snapshot and bounded in-memory ring buffer of recent redacted server events/errors (never holding raw PATs or document bodies).

## Test Plan
- Test memory validation bounds (reject negative/too-low RAM caps like `32` MB, accept `800` / `2042`), `.gitdb/settings.json` commit persistence, and log ring-buffer secret redaction.
