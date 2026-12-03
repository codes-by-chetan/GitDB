# TASK-063: Persist Mode State & Wire Admin Storage Engine API & UI

- **Status:** Pending
- **User Story:** [US-018](./US-018-storage-preflight-and-mode-state-machine.md)
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`)
- **Blocked By:** `TASK-062`
- **Target Files:** `apps/server/src/routes/admin-storage.ts`, `apps/admin/src/pages/StoragePage.tsx`

---

## Objective
Expose live preflight, activation, deactivation, and job-polling endpoints and wire them cleanly into the Admin Storage Engine UI.

## Detailed Implementation Steps
1. Wire `GET /admin/storage/status`, `POST /admin/storage/local-git/preflight`, `POST /admin/storage/local-git/activate`, `POST /admin/storage/local-git/deactivate`, and `GET /admin/storage/jobs/:jobId`.
2. Persist `desiredMode` in `.gitdb/settings.json` (while tracking runtime `activeMode` in memory + local state); on boot when `desiredMode === 'local-git'`, either verify existing valid clone + preflight before activating or safely fall back to `github-api` with degraded warning if disk was wiped/ephemeral.
3. Update `StoragePage.tsx` to display all 7 preflight checks, ephemeral storage warnings, live job progress bar, and Activate / Deactivate actions.
