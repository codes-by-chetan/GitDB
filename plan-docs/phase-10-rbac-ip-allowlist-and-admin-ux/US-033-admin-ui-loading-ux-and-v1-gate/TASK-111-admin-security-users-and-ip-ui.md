# TASK-111: Build Admin Security Access Center UI (DB Users, Roles & IP Allowlist)

- **Status:** Pending
- **User Story:** [US-033](./US-033-admin-ui-loading-ux-and-v1-gate.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `US-031`, `US-032`, `TASK-109`
- **Target Files:** `apps/admin/src/pages/SecurityUsersPage.tsx`, `apps/admin/src/pages/NetworkAccessPage.tsx`, `apps/admin/src/App.tsx`, `apps/admin/src/api/client.ts`

---

## Objective
Expose clean Admin Studio control panels for MongoDB-style Database Users, Roles, and CIDR IP Whitelisting alongside existing API Access Keys.

## Detailed Implementation Steps
1. Add navigation routes under `Runtime & Access` in `apps/admin/src/App.tsx`:
   - `DB Users & Roles` (`/security/users`)
   - `IP Whitelist` (`/security/network`)
2. Build `SecurityUsersPage.tsx`:
   - Create/disable/rotate-password/delete DB Users, assign per-DB built-in roles (`read`, `readWrite`, `dbAdmin`, `userAdmin`, `clusterAdmin`) or Custom Roles, and manage custom role privilege rules safely with loading/confirmation states.
3. Build `NetworkAccessPage.tsx`:
   - Display current enforcement mode (`allowlist` vs `allow-all`), detected caller IP chip with one-click **"Add My Current IP"** shortcut, CIDR rule creator (IPv4/IPv6 + optional temporary TTL e.g. 6h/24h/7d + `all | data-api | admin-ui` scope), trusted proxy CIDR list editor, and self-lockout confirmation prompt.

## Test Plan
- Build `apps/admin` cleanly (`vite build`), verify zero TypeScript/ESLint errors, and test CRUD workflows against live `/admin/security/*` backend routes.
