# TASK-069: Add `useDb()` Handles in `@gitdb/client` & Switch Express Example DB

- **Status:** Done
- **User Story:** [US-020](./US-020-logical-databases-and-storage-layout.md)
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Blocked By:** `TASK-068`
- **Target Files:** `packages/client/src/gitdb.ts`, `packages/client/src/model.ts`, `examples/express/src/config/gitdb.config.ts`, `tests/integration/`

---

## Objective
Give `@gitdb/client` MongoDB/Mongoose-like `client.db(name)` / `client.useDb(name)` scoping and update the Express workbench example to store its collections inside a dedicated database.

## Detailed Implementation Steps
1. Extend `GitDBClientConfig` with optional `database?: string` (defaults to `'default'`).
2. Add `DatabaseHandle` (or `db.useDb(name)`) sharing the same `GitDBHttpClient` transport and configuration while binding `model()`, `listCollections()`, and `getCollectionSchema()` to `/api/v1/databases/:db/...`.
3. Update `examples/express/src/config/env.config.ts` & `gitdb.config.ts` to read `GITDB_DATABASE` (default `'express_workbench'`) cleanly so Express sample collections never pollute `'default'`.
4. Maintain 100% backward compatibility when `database` is omitted (`'default'`).

## Test Plan
- Client SDK unit tests verifying URL routing for `'default'` vs named DB handles, plus integration test confirming `db.useDb('tenant_a').model('users')` and `db.useDb('tenant_b').model('users')` remain isolated over live Fastify HTTP.
