# TASK-037: Build Cache/Memory, Settings, Storage, Sync & Logs Pages

- **Status:** Pending
- **User Story:** [US-010](./US-010-react-admin-dashboard.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `TASK-034`
- **Target Files:** `apps/admin/src/pages/CacheMemoryPage.tsx`, `apps/admin/src/pages/SettingsPage.tsx`, `apps/admin/src/pages/StoragePage.tsx`, `apps/admin/src/pages/SyncPage.tsx`, `apps/admin/src/pages/LogsPage.tsx`

---

## Objective
Build the remaining admin monitoring and configuration views—highlighting live memory management controls, storage engine status, sync controls, and redacted logs.

## Detailed Implementation Steps
1. **Cache & Performance (`CacheMemoryPage.tsx`):**
   - Visualize live RSS, V8 heap used/limit, detected OS/cgroup hardware ceiling, live available headroom, effective shared-service ceiling, partition allocations (baseline, `Buffer` LRU, `BoundedMetadataIndex`, buffers, Git reserve), cache hit/miss/eviction metrics, and manual cache refresh/flush trigger.
2. **Server Settings (`SettingsPage.tsx`):**
   - Memory Profile selector: `Constrained (512 MB Default)`, `Auto (Self-Inspect Live Headroom)`, `Capped (User RAM Limit)` with numeric MB input (e.g. `800`, `2042`) + `restartRequired` warning banner or restart button when raising above current worker V8 heap limit.
   - Cache TTL/freshness policy, document size/depth limits, `requireIfMatch` default, rate pacing, shutdown grace timeout settings, and Admin password rotation form (`PUT /admin/auth/password`).
3. **Storage Engine (`StoragePage.tsx`) & Sync Manager (`SyncPage.tsx`):**
   - Show active `github-api` mode; wire preflight/activate/deactivate and fetch/push UI controls cleanly (showing "Available when Phase 4 `local-git` module is enabled" if backend returns unavailable before Phase 4).
4. **Logs & Monitoring (`LogsPage.tsx`):** Filterable redacted log stream (auth, errors, throttling, memory pressure warnings).
