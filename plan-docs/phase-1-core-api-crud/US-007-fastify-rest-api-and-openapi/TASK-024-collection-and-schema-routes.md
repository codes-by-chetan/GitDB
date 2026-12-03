# TASK-024: Implement Collection & Schema Read Routes

- **Status:** Pending
- **User Story:** [US-007](./US-007-fastify-rest-api-and-openapi.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-023`
- **Target Files:** `apps/server/src/routes/collections.ts`

---

## Objective
Expose read routes under `/api/v1` for listing configured collections and fetching active server-enforced collection schemas.

## Detailed Implementation Steps
1. Implement `GET /api/v1/collections` (requires `collections:read` scope; filters list to collections allowed by API key if scoped):
   - Returns `{ collections: Array<{ name, hasSchema, documentCountEstimate? }> }` derived from hydrated `.gitdb/schemas/*.json` + observed `collections/` directories.
2. Implement `GET /api/v1/collections/:collection/schema`:
   - Validates `:collection` against strict allowlist.
   - Returns `200` with the active `.gitdb/schemas/<collection>.json` definition or `404` if no schema is registered for that collection.

## Test Plan
- Verify scoped API key only sees authorized collections.
- Verify invalid collection names (`../secret`) return `422`.
