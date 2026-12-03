# TASK-023: Build Fastify App Factory, Rate Limiting & Health Probes

- **Status:** Pending
- **User Story:** [US-007](./US-007-fastify-rest-api-and-openapi.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `US-006`
- **Target Files:** `apps/server/src/app.ts`, `apps/server/src/main.ts`, `apps/server/src/routes/health.ts`, `apps/server/src/middleware/rate-limit.ts`

---

## Objective
Assemble the Fastify application factory with defensive HTTP defaults, per-client rate limiting, central sanitized error handler, and Kubernetes/Docker health probes.

## Detailed Implementation Steps
1. Configure Fastify in `app.ts`:
   - `bodyLimit` bounded per server/memory config (e.g. default 1 MB), configurable `trustProxy` for reverse-proxy TLS termination.
   - Custom JSON parser or post-parse hook running `@gitdb/schema` unsafe-key/depth sanitizer before handlers receive body objects.
   - Global `setErrorHandler` converting `GitDBError` -> `toPublicErrorPayload(err)` (never emitting raw GitHub payloads, stack traces, or tokens in production).
2. Implement public endpoint rate-limit middleware (`@fastify/rate-limit` or lightweight bounded in-memory sliding-window limiter capped by entry count for 512 MB safety) returning `429` + `Retry-After`.
3. Implement health routes:
   - `GET /health/live`: always returns `200 { status: 'alive', uptimeSec }`.
   - `GET /health/ready`: checks `lifecycleState === 'ready'`; returns `503 { status: lifecycleState }` when `awaiting-github-setup`, `degraded`, or `draining`.
   - Gate `/api/v1/*` with lifecycle check returning `503` while `awaiting-github-setup` or `draining`.

## Test Plan
- Test `/health/live` returns 200 while `/health/ready` returns 503 during `awaiting-github-setup` and `draining`, and 200 once hydrated.
- Test oversized body returns 413/422 and prototype-pollution JSON fails safely.
