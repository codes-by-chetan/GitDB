# US-009: Admin Control-Plane API Endpoints

- **Status:** Pending
- **Phase:** Phase 2 — SDK and Dashboard
- **Priority:** High (Wave 5 — Track B)
- **Blocked By:** `US-006`, `US-007`
- **Unblocks:** `US-010`, `US-016`
- **Parallelizable With:** `US-008`, `US-012`, `US-013`, `US-014`, `US-015`
- **App:** `apps/server` (`apps/server/src/routes/admin.ts`)

---

## User Story

> **As an** operator using the GitDB Admin dashboard,  
> **I want** authenticated, CSRF-protected `/admin/*` endpoints for cold-start setup, GitHub repo management, collection schemas, API keys, memory configuration, metrics, and logs,  
> **So that** the React Admin UI can manage GitDB safely without ever exposing raw PATs, encryption keys, or shell commands.

---

## Context & Spec Traceability
- [Section 15.2 — Admin endpoints (proposed)](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L583-L607)
- [Section 16 — Security requirements](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L629-L645)

---

## Acceptance Criteria
1. All `/admin/*` endpoints (except login/bootstrap auth entrypoint) require a valid authenticated admin session cookie and enforce `X-CSRF-Token` on mutations.
2. Setup & GitHub routes support cold-start PAT entry (when not set via env), listing/creating private repositories, verifying permissions, and triggering `.gitdb/` hydration.
3. Collection & schema routes manage `.gitdb/schemas/<collection>.json` and admin document inspection/editing with conflict reporting.
4. API Access routes create, scope, rotate, and revoke API keys (showing raw secret once at creation and committing hashed records to `.gitdb/auth.json`).
5. Memory endpoints (`GET /admin/system/memory`, `PUT /admin/settings/memory`) persist settings to `.gitdb/settings.json`, enforce floor/ceiling bounds, and expose `restartRequired` / live headroom state cleanly.
6. `/admin/storage/status` returns `github-api` active status cleanly (and returns `501`/feature-disabled for `local-git` actions until Phase 4 `US-018` wires them).

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-031` | Implement admin auth, setup, and GitHub connection routes | Pending | `apps/server/src/routes/admin-auth.ts`, `admin-github.ts` | [TASK-031](./TASK-031-admin-setup-and-github-routes.md) |
| `TASK-032` | Implement admin collections, schema, document, and API key routes | Pending | `apps/server/src/routes/admin-collections.ts`, `admin-keys.ts` | [TASK-032](./TASK-032-admin-collections-and-api-keys-routes.md) |
| `TASK-033` | Implement memory settings, storage status, metrics, and logs routes | Pending | `apps/server/src/routes/admin-system.ts` | [TASK-033](./TASK-033-admin-memory-metrics-and-logs-routes.md) |
