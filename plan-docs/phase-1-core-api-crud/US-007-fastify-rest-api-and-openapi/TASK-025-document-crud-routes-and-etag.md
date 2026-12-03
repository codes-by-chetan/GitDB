# TASK-025: Implement Document CRUD Routes, `ETag` & `If-Match`

- **Status:** Pending
- **User Story:** [US-007](./US-007-fastify-rest-api-and-openapi.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-023`, `US-005`
- **Target Files:** `apps/server/src/routes/documents.ts`

---

## Objective
Implement the `/api/v1/collections/:collection/documents` REST endpoints with strict validation, optimistic concurrency headers, and consistent JSON envelopes.

## Detailed Implementation Steps
1. **`POST /api/v1/collections/:collection/documents`** (`documents:write`):
   - Validate body, enforce collection schema, generate server ObjectId, commit via `GitDBEngine.createDocument`.
   - Support optional `Idempotency-Key` header tracking (bounded short-TTL LRU + in-flight coalescing so duplicate concurrent retries return the first result; documented as v1 in-memory best-effort and persisted in v1.x/v2).
   - Return `201` with `ETag: "<revision>"` and `{ document, revision, commitSha? }`.
2. **`GET /api/v1/collections/:collection/documents/:id`** (`documents:read`):
   - Validate ObjectId -> fetch via engine -> return `200` with `ETag: "<revision>"` and `{ document, revision }` or `404`.
3. **`PATCH` & `PUT /api/v1/collections/:collection/documents/:id`** (`documents:write`):
   - Require `If-Match` header (strip weak/quotes cleanly) or documented revision precondition by default (`settings.limits.requireIfMatch`, returning `412 Precondition Failed` when missing/stale and `409 Conflict` if GitHub rejects concurrent write).
   - Return `200` with updated `ETag` and `{ document, revision, commitSha? }`.
4. **`DELETE /api/v1/collections/:collection/documents/:id`** (`documents:delete`):
   - Require `If-Match` / revision precondition -> return `204 No Content` (or `404`/`409`/`412`).
5. **`GET /api/v1/collections/:collection/documents?limit=&cursor=`** (`documents:read`):
   - Bound `limit` (e.g. default `20`, max `100`), return lightweight index entries `{ items: Array<{ _id, path, revision? }>, nextCursor?, limit }` (no N+1 Blob API fetches by default; optional `includeValues=true` strictly capped e.g. `max <= 20`), documenting explicitly that v1 listing is bounded path pagination without `find()` filtering.

## Test Plan
- Verify all HTTP verbs, `ETag` emission, `If-Match` matching/mismatching (`412`), repo SHA conflict (`409`), schema violation (`422`), missing doc (`404`), and bounded list pagination.
