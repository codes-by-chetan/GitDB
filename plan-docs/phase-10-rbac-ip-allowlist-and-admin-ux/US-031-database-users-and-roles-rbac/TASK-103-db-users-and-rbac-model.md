# TASK-103: Implement DB Users, Built-in/Custom Roles & Evaluator

- **Status:** Pending
- **User Story:** [US-031](./US-031-database-users-and-roles-rbac.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `US-020`
- **Target Files:** `packages/core/src/storage/repo-files.ts`, `apps/server/src/auth/rbac.ts`, `apps/server/tests/`

---

## Objective
Define MongoDB-compatible built-in and custom role semantics persisted safely in `.gitdb/auth.json` with deterministic permission evaluation.

## Detailed Implementation Steps
1. Extend `RepoAuthFile` (`version: 1 | 2` backward-compatible!) cleanly with:
   - `dbUsers`: `{ id, username, authDatabase, passwordHash, roles: [{ role, db }], disabled, createdAt, updatedAt }`
   - `customRoles`: `{ name, db, privileges: [{ resource: { db, collection }, actions }], inheritedRoles: [{ role, db }] }`
2. Define canonical `DbAction` union (`find`, `insert`, `update`, `remove`, `listCollections`, `createCollection`, `dropCollection`, `createIndex`, `modifySchema`, `createUser`, `grantRole`).
3. Implement `RbacEngine` expanding built-in + custom inherited roles cleanly (detecting and rejecting cyclic role inheritance at write time!) and answering `isAuthorized(principal, { db, collection, action })`.

## Test Plan
- Unit tests in `apps/server/tests/`: built-in role action matrix (`read` cannot `insert`, `readWrite` cannot `modifySchema`), cross-DB isolation (`readWrite` on `'app_a'` denied on `'app_b'`), custom role inheritance resolution, and cyclic inheritance rejection.
