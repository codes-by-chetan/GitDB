# TASK-105: Add Admin RBAC Routes & Privilege Escalation Security Tests

- **Status:** Pending
- **User Story:** [US-031](./US-031-database-users-and-roles-rbac.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `TASK-104`
- **Target Files:** `apps/server/src/routes/admin-security.ts`, `tests/security/rbac-security.test.ts`

---

## Objective
Expose CSRF-protected Admin Control-Plane APIs to manage DB Users and Custom Roles, and verify zero privilege-escalation paths exist.

## Detailed Implementation Steps
1. Register routes on `admin-security.ts` (all mutations require Admin session + valid `X-CSRF-Token`, persisted via `RepoCommitCoordinator` in `.gitdb/auth.json` on private repos only):
   - `GET/POST/PATCH/DELETE /admin/security/users`
   - `GET/POST/PUT/DELETE /admin/security/roles`
2. Never return `passwordHash` in any list/get response.
3. Add security suite (`tests/security/rbac-security.test.ts`) testing: disabled user blocked immediately, cross-DB escalation denied, `.gitdb/*` control-plane paths unreachable via Data API regardless of role, and private-repo guard preservation.

## Test Plan
- Run `tests/security/rbac-security.test.ts` and `apps/server/tests/admin-routes.test.ts`.
