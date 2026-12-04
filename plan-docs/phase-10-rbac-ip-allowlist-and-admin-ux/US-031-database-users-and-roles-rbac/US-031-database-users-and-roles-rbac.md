# US-031: Database Users & Fine-Grained Role-Based Access Control

- **Status:** Pending
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Priority:** High (Wave 10 — Track C)
- **Blocked By:** `US-020`
- **Unblocks:** `US-033`
- **Parallelizable With:** `US-024`, `US-025`
- **Packages / Apps:** `packages/core`, `apps/server`, `packages/client`, `tests/security`

---

## User Story

> **As a** database operator running MongoDB-style multi-database deployments on GitDB,  
> **I want** named Database Users authenticated per database with built-in (`read`, `readWrite`, `dbAdmin`, `userAdmin`, `clusterAdmin`) and custom resource-action Roles,  
> **So that** applications and team members follow strict least-privilege authorization across `(database, collection, action)` alongside scoped API Keys.

---

## Context & Design Notes
- Just like MongoDB RBAC:
  - **Built-in roles:** `read`, `readWrite`, `dbAdmin` (schemas & indexes), `userAdmin` (DB users/roles in own DB), `readAnyDatabase`, `readWriteAnyDatabase`, `clusterAdmin`.
  - **Custom roles:** named roles specifying `{ privileges: [{ resource: { db, collection }, actions: [...] }], roles: [...] }` (supporting empty collection `""` = all non-system collections in DB, or specific collection name).
  - Stored cleanly inside `.gitdb/auth.json` (`RepoAuthFile` v2, private repo **only**!) using `scrypt` password hashes — zero plaintext passwords persisted or returned!

---

## Acceptance Criteria
1. `.gitdb/auth.json` stores Database Users and Custom Roles safely alongside existing Admin credentials & Scoped API Keys, hydrating cleanly on server restart (`public` repos remain strictly blocked).
2. Built-in & Custom Role evaluator checks `(database, collection, action)` authorization cleanly on every `/api/v1/*` endpoint for both DB User credentials (short-lived token exchange or HTTP Basic/Bearer) and API Keys.
3. `@gitdb/client` accepts `auth: { username, password, authDatabase? }` in addition to `apiKey`.
4. Admin endpoints (`/admin/security/users`, `/admin/security/roles`) allow full CRUD with CSRF protection and reject privilege escalation cleanly (`403`).

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-103` | Design `.gitdb/auth.json` v2 DB Users, Built-in/Custom Roles & evaluator | Pending | `packages/core/src/storage/repo-files.ts`, `apps/server/src/auth/rbac.ts` | [TASK-103](./TASK-103-db-users-and-rbac-model.md) |
| `TASK-104` | Wire DB User authentication & unified RBAC checks in Server & Client SDK | Pending | `apps/server/src/middleware/auth.ts`, `routes/`, `packages/client/src/` | [TASK-104](./TASK-104-unified-rbac-enforcement-and-sdk.md) |
| `TASK-105` | Add Admin DB Users/Roles routes & privilege-escalation security tests | Pending | `apps/server/src/routes/admin-security.ts`, `tests/security/` | [TASK-105](./TASK-105-admin-rbac-routes-and-security-tests.md) |
