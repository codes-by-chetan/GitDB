# TASK-068: Implement `.gitdb/databases.json` Registry & Multi-DB Server Routing

- **Status:** Done
- **User Story:** [US-020](./US-020-logical-databases-and-storage-layout.md)
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Blocked By:** `TASK-067`
- **Target Files:** `packages/core/src/storage/repo-files.ts`, `packages/core/src/engine.ts`, `apps/server/src/runtime.ts`, `apps/server/src/routes/collections.ts`, `apps/server/src/routes/documents.ts`, `apps/server/src/routes/admin-collections.ts`

---

## Objective
Add logical database registration, cold-start hydration, and database-scoped REST/Admin endpoints to GitDB Server & Engine without breaking existing `/api/v1/collections/*` routes.

## Detailed Implementation Steps
1. Extend `CONTROL_PLANE_PATHS` and `repo-files.ts` with `.gitdb/databases.json` (`RepoDatabasesFile`: `{ version: 1, databases: { [dbName]: { createdAt, legacyRootLayout?, schemaMode? } } }`) and per-DB schema dir `.gitdb/databases/<db>/schemas/<collection>.json`.
2. Update `GitDBEngine` methods (`createDocument`, `getDocument`, `patchDocument`, `replaceDocument`, `deleteDocument`, `listDocuments`) to accept `database?: string` (defaulting to `'default'`), checking legacy `collections/` fallback for `'default'` if configured in `databases.json` so existing repos migrate seamlessly.
3. Add Fastify Data API routes:
   - `GET /api/v1/databases` (filtered by caller's permitted databases)
   - `GET /api/v1/databases/:db/collections` & `/schema`
   - `POST/GET/PATCH/PUT/DELETE /api/v1/databases/:db/collections/:collection/documents(/:id)`
   - Route existing `/api/v1/collections/*` through `'default'` database handler.
4. Add Admin routes (`/admin/databases`, `POST /admin/databases`, `DELETE /admin/databases/:db` empty-check guard) and update `runtime.ts` repo hydration & schema loader to hydrate all databases on startup.
5. Update OpenAPI spec (`apps/server/src/openapi.ts`) cleanly.

## Test Plan
- Unit/integration tests verifying multi-database isolation (same collection name `'users'` across `'app_a'` and `'app_b'` with separate documents and schemas), legacy `'default'` fallback hydration, and OpenAPI schema generation.
