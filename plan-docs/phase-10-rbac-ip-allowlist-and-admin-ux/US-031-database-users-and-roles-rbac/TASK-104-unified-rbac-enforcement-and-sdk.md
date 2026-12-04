# TASK-104: Wire DB User Authentication & Unified RBAC Across Server & SDK

- **Status:** Pending
- **User Story:** [US-031](./US-031-database-users-and-roles-rbac.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `TASK-103`
- **Target Files:** `apps/server/src/middleware/auth.ts`, `apps/server/src/auth/api-keys.ts`, `apps/server/src/routes/`, `packages/client/src/`

---

## Objective
Allow applications to authenticate using either Scoped API Keys (`gdb_live_...`) or Database User accounts (`username + password + authDatabase`) through a single RBAC authorization middleware.

## Detailed Implementation Steps
1. Add `POST /api/v1/auth/token` exchanging `{ username, password, authDatabase }` (scrypt verified, rate-limited!) for a short-lived signed Data API JWT/token, PLUS optional HTTP `Basic` credential verification.
2. Map API Key scopes (`documents:read`, `documents:write`, `documents:delete`, `collections:read`, `schemas:write`) cleanly onto `DbAction` checks inside `authenticateApiRequest(req, runtime, { db, collection, action })` so API keys and DB users share one consistent authorization boundary.
3. Extend `@gitdb/client` `GitDBClientConfig` with `auth?: { username: string; password: string; authDatabase?: string }` alongside `apiKey`, auto-refreshing short-lived tokens transparently on `401`.
4. Ensure any `.populate()` / `findByRef` sub-operations verify read permission on the target collection too!

## Test Plan
- Integration tests authenticating via DB User token vs Basic auth vs Scoped API Key, checking collection-level isolation and automatic token refresh on expiry.
