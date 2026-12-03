# TASK-031: Implement Admin Auth, Setup & GitHub Connection Routes

- **Status:** Pending
- **User Story:** [US-009](./US-009-admin-control-plane-api.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `US-006`, `US-007`
- **Target Files:** `apps/server/src/routes/admin-auth.ts`, `apps/server/src/routes/admin-github.ts`

---

## Objective
Implement admin login/logout, cold-start setup status, PAT verification, repository listing/creation, and repository hydration endpoints with strict SSRF and secret-redaction guarantees.

## Detailed Implementation Steps
1. **`GET /admin/session` / `POST /admin/login` / `POST /admin/logout` / `PUT /admin/auth/password`:**
   - Returns `{ authenticated, setupState: { needsAdminPassword, hasEnvPat, hasPat, hasRepo, lifecycleState }, csrfToken }`.
   - Accepts bootstrap token or admin password hash, sets `HttpOnly` session cookie; `PUT /admin/auth/password` validates current password, rotates `admin.passwordHash` in `.gitdb/auth.json`, and invalidates stale sessions.
2. **`POST /admin/setup`:**
   - Accepts optional new admin credentials (if uninitialized), PAT (ignored/rejected if locked by env unless explicit override flag, or skipped when `GITDB_GITHUB_PAT` already set), and target `{ owner, repo, branch }` or `createPrivateRepo` request.
   - Runs `connectAndHydrateRepository()` -> transitions engine to `ready`.
3. **`GET /admin/github/repositories`**, **`POST /admin/github/verify`**, **`PUT /admin/github/connection`**:
   - Validates repo owner/name format and enforces `https://github.com` / `api.github.com` SSRF allowlist.
   - Always masks stored PAT in responses (`hasPat: true, maskedPat: '...abcd'`); never returns raw PAT.

## Test Plan
- Test cold-start setup with env PAT vs UI PAT, public repo warning/block, masked PAT output, and SSRF validation.
