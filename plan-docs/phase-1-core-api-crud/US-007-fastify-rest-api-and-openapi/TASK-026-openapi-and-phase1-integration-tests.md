# TASK-026: Generate OpenAPI Spec & Phase 1 Integration Test Suite

- **Status:** Pending
- **User Story:** [US-007](./US-007-fastify-rest-api-and-openapi.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-024`, `TASK-025`
- **Target Files:** `apps/server/src/openapi.ts`, `tests/integration/phase1-crud.test.ts`

---

## Objective
Produce an up-to-date OpenAPI 3.1 contract alongside Fastify routes and validate all Phase 1 workflows via automated integration tests.

## Detailed Implementation Steps
1. Wire `@fastify/swagger` (or explicit schema registry export) generating OpenAPI 3.1 JSON (`/api/v1/openapi.json` — gated or documented cleanly without exposing internal admin details if desired) covering every `/api/v1` and `/health/*` route and error schema.
2. Build `tests/integration/phase1-crud.test.ts` using Fastify `app.inject()` + an HTTP-level mocked GitHub API server (`msw` or local Node HTTP test server):
   - Scenario A: Boot without `GITDB_GITHUB_PAT` -> `/health/ready` is `503`, DB routes return `503`, bootstrap setup authenticates PAT -> selects private repo -> initializes `.gitdb/` -> `/health/ready` becomes `200`.
   - Scenario B: Restart server against the **same mocked private repo** without local disk -> re-enter PAT -> verify schemas, API keys, and admin password hash hydrate and previously issued API keys continue working!
   - Scenario C: Full `POST` / `GET` / `PATCH` / `PUT` / `DELETE` / `GET list` cycle, stale `If-Match` -> `412`, concurrent GitHub `409`, schema violation -> `422`, token never leaked in response/logs.

## Test Plan
- Ensure entire Phase 1 integration suite runs deterministically in CI without live GitHub credentials.
