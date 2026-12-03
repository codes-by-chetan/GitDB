# US-007: Fastify REST API, Health Endpoints & OpenAPI

- **Status:** Pending
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Priority:** Critical (Wave 4 — Milestone 1 Gate)
- **Blocked By:** `US-005`, `US-006`
- **Unblocks:** `US-008`, `US-009`, `US-016`
- **Parallelizable With:** `US-013`
- **App:** `apps/server` (`apps/server/src/app.ts`, `main.ts`, `routes/`, `middleware/`)

---

## User Story

> **As an** application developer or platform operator,  
> **I want** a Fastify REST API at `/api/v1` with CRUD routes, optimistic concurrency headers, public rate limiting, liveness/readiness probes, and an OpenAPI specification,  
> **So that** backend clients can perform durable GitHub-confirmed JSON operations securely.

---

## Context & Spec Traceability
- [Section 7 — REST API — initial contract](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L322-L342)
- [Section 16 — Security requirements](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L629-L645)
- [Section 20 — Error and failure handling](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L708-L726)

---

## Acceptance Criteria
1. Fastify instance configures strict JSON payload size limits, proxy trust settings, sanitized error serialization (`toPublicErrorPayload`), and per-client rate limiting.
2. `/health/live` returns `200` when the process is alive; `/health/ready` returns `200` only in `ready` state and `503` during `awaiting-github-setup`, `degraded`, or `draining`.
3. `/api/v1/collections`, `/api/v1/collections/:collection/schema`, and `/api/v1/collections/:collection/documents` (`POST`, `GET`, `PATCH`, `PUT`, `DELETE`, bounded `GET ?limit=&cursor=`) work end-to-end with `ETag` and `If-Match`.
4. All documented HTTP error codes (`401`, `403`, `404`, `409`, `412`, `422`, `429`, `503`) are accurately mapped and tested.
5. OpenAPI 3.1 specification is generated/served cleanly and Phase 1 integration tests pass end-to-end against mocked GitHub API + cold-start hydration.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-023` | Build Fastify factory, rate limiting, and health probes | Pending | `apps/server/src/app.ts`, `apps/server/src/routes/health.ts` | [TASK-023](./TASK-023-fastify-app-rate-limit-and-health.md) |
| `TASK-024` | Implement collection and schema read routes | Pending | `apps/server/src/routes/collections.ts` | [TASK-024](./TASK-024-collection-and-schema-routes.md) |
| `TASK-025` | Implement document CRUD routes, ETag, and If-Match | Pending | `apps/server/src/routes/documents.ts` | [TASK-025](./TASK-025-document-crud-routes-and-etag.md) |
| `TASK-026` | Generate OpenAPI spec and Phase 1 integration test suite | Pending | `apps/server/src/openapi.ts`, `tests/integration/phase1-crud.test.ts` | [TASK-026](./TASK-026-openapi-and-phase1-integration-tests.md) |
