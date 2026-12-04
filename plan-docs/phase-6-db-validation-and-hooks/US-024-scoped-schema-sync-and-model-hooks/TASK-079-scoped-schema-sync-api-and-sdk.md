# TASK-079: Add `schemas:write` Scope, Schema Sync Endpoint & `db.syncSchemas()`

- **Status:** Pending
- **User Story:** [US-024](./US-024-scoped-schema-sync-and-model-hooks.md)
- **Phase:** Phase 6 — DB-Level Validation v2, Normalization & Model Lifecycle Hooks
- **Blocked By:** `US-020`, `US-023`
- **Target Files:** `apps/server/src/auth/api-keys.ts`, `apps/server/src/routes/collections.ts`, `packages/client/src/gitdb.ts`

---

## Objective
Allow authorized applications to synchronize declarative client `Schema` definitions (and later indexes/relations) to GitDB server `.gitdb/databases/<db>/schemas/*.json` files safely.

## Detailed Implementation Steps
1. Add `'schemas:write'` to `ALL_API_KEY_SCOPES` in `apps/server/src/auth/api-keys.ts` (keep existing keys untouched; reject keys missing `'schemas:write'` with `403`).
2. Register `PUT /api/v1/databases/:db/collections/:collection/schema` (and `/api/v1/collections/:collection/schema` alias) authenticated via `'schemas:write'` & DB role checks, persisting through `RepoCommitCoordinator` + comparing canonical JSON to avoid empty no-op commits when unchanged!
3. Support optional `If-Match` / `onlyIfMissing` query or header guard so clients don't accidentally clobber manual Admin Studio schema edits unless `strategy: 'update'`.
4. Implement `Model.syncSchema()` and `db.syncSchemas(options?)` in `packages/client/src/gitdb.ts`.

## Test Plan
- Security & integration tests verifying keys without `schemas:write` receive `403`, unchanged schemas trigger zero Git commits, and `db.syncSchemas()` pushes collection definitions that server immediately enforces against raw `curl` requests.
