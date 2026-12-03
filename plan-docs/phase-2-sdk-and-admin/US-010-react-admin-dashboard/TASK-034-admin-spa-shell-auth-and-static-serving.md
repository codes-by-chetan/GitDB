# TASK-034: Scaffold React/Vite Admin SPA Shell, Auth & Static Serving

- **Status:** Pending
- **User Story:** [US-010](./US-010-react-admin-dashboard.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `US-009`
- **Target Files:** `apps/admin/src/App.tsx`, `apps/admin/src/api/client.ts`, `apps/admin/src/state/session.tsx`, `apps/server/src/app.ts`

---

## Objective
Create the Admin SPA shell, authenticated API client with automatic CSRF header propagation, and Fastify production static asset serving.

## Detailed Implementation Steps
1. Configure lightweight Vite + React + TypeScript build in `apps/admin` (minimize bundle dependencies so build runs quickly even on modest machines).
2. Implement `adminApi` wrapper sending `credentials: 'include'` and attaching `X-CSRF-Token` from `/admin/session` state on all `POST`/`PUT`/`PATCH`/`DELETE` calls.
3. Build Login screen supporting bootstrap token (`GITDB_BOOTSTRAP_TOKEN`) or admin username/password login, redirecting automatically to Setup Wizard when `lifecycleState === 'awaiting-github-setup'`.
4. Wire Fastify `@fastify/static` (in `apps/server`) to serve `apps/admin/dist` at root `/` (using non-colliding SPA client routes `/login`, `/setup`, `/overview`, `/connection`, `/storage`, `/collections`, `/keys`, `/cache`, `/sync`, `/logs`, `/settings`) so page refreshes never collide with `/admin/*` REST API routes, `/api/v1/*`, or `/health/*`; configure Vite dev proxy for `/admin/*` and `/health/*` in development.

## Verification
- Build `apps/admin`, serve via `apps/server`, confirm login + CSRF flow works without storing secrets in `localStorage` or `sessionStorage`.
