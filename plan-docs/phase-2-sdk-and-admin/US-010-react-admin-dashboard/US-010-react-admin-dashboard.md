# US-010: React Admin Panel SPA

- **Status:** Pending
- **Phase:** Phase 2 — SDK and Dashboard
- **Priority:** High (Wave 5 — Track B)
- **Blocked By:** `US-009`
- **Unblocks:** `US-016`
- **Parallelizable With:** `US-008`, `US-011`, `US-012`, `US-013`, `US-014`, `US-015`
- **App:** `apps/admin` (built & served as static assets by `apps/server` in production)

---

## User Story

> **As a** GitDB administrator,  
> **I want** a clean, responsive React Admin UI served directly by the GitDB server,  
> **So that** I can complete PAT/repository setup, inspect collections and schemas, create API keys, toggle memory profiles/RAM caps, and monitor operations without editing files manually.

---

## Context & Spec Traceability
- [Section 4 — Admin directory layout](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L126-L132)
- [Section 15.1 — Admin panel screens (1–10)](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L570-L581)

---

## Acceptance Criteria
1. All 10 screens specified in Section 15.1 exist and connect to `/admin/*` endpoints with session cookies + `X-CSRF-Token`.
2. Setup Wizard adapts cleanly: skips PAT input if `GITDB_GITHUB_PAT` is set in env, skips repo selection if `GITDB_GITHUB_REPO` is set, enforces private repo guidance, and reflects `.gitdb/` hydration status.
3. API Access screen displays a newly created/rotated API key **exactly once** with a copy dialog and never stores PATs or API keys in `localStorage`.
4. Cache & Performance / Server Settings pages expose `constrained` (512 MB default), `auto`, and `capped` (`userCapMb` input), live headroom/partition breakdown, and `restartRequired` notices.
5. Production Vite bundle builds cleanly and is served by Fastify at `/admin` (or `/`) with SPA fallback and zero bloat impacting the 512 MB runtime budget.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-034` | Scaffold React/Vite Admin SPA shell, auth, and Fastify static serving | Pending | `apps/admin/src/api/`, `state/`, `apps/server/src/app.ts` | [TASK-034](./TASK-034-admin-spa-shell-auth-and-static-serving.md) |
| `TASK-035` | Build First-run Setup Wizard and GitHub Connection pages | Pending | `apps/admin/src/pages/SetupPage.tsx`, `GitHubConnectionPage.tsx` | [TASK-035](./TASK-035-admin-setup-wizard-and-github-pages.md) |
| `TASK-036` | Build Overview, Collections/Schema Browser, and API Access pages | Pending | `apps/admin/src/pages/OverviewPage.tsx`, `CollectionsPage.tsx`, `ApiKeysPage.tsx` | [TASK-036](./TASK-036-admin-overview-collections-and-api-keys.md) |
| `TASK-037` | Build Cache/Memory, Settings, Storage, Sync, and Logs pages | Pending | `apps/admin/src/pages/CacheMemoryPage.tsx`, `SettingsPage.tsx`, `StoragePage.tsx`, `SyncPage.tsx`, `LogsPage.tsx` | [TASK-037](./TASK-037-admin-memory-settings-sync-and-logs-pages.md) |
