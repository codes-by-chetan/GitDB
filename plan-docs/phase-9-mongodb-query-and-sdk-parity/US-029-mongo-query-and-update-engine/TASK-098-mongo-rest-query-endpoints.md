# TASK-098: Add REST `find`, `count`, `insertMany`, `update*` & `delete*` Endpoints

- **Status:** Pending
- **User Story:** [US-029](./US-029-mongo-query-and-update-engine.md)
- **Phase:** Phase 9 — MongoDB Query, Update & Client SDK Parity
- **Blocked By:** `TASK-097`
- **Target Files:** `apps/server/src/routes/documents.ts`, `apps/server/src/openapi.ts`, `tests/integration/`

---

## Objective
Expose bounded MongoDB-like query, count, bulk insert, and conditional update/delete REST routes on Fastify with RBAC scope checks and `ETag` support.

## Detailed Implementation Steps
1. Add endpoints under `/api/v1/databases/:db/collections/:collection/...` (plus default-DB `/api/v1/collections/:collection/...` aliases):
   - `POST /find` (`{ filter, projection, sort, limit, skip, cursor, populate }`) -> `documents:read`
   - `POST /count` (`{ filter }`) -> `documents:read`
   - `POST /insert-many` (`{ documents, ordered? }`) -> `documents:write`
   - `POST /update-one` / `POST /find-one-and-update` / `POST /update-many` (`{ filter, update, upsert?, returnDocument? }`, honoring `If-Match` when targeting exact rev) -> `documents:write`
   - `POST /delete-one` / `POST /find-one-and-delete` / `POST /delete-many` (`{ filter }`) -> `documents:delete`
2. Check target collection permissions for any `populate` paths (`documents:read`).
3. Update OpenAPI 3.1 route definitions in `apps/server/src/openapi.ts`.

## Test Plan
- Fastify integration tests covering filter queries, sort/skip/limit, projections, `count`, `upsert: true`, `findOneAndUpdate`, `insertMany`, and OpenAPI JSON schema generation.
