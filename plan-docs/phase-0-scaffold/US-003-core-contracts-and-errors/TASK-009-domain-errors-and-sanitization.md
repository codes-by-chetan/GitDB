# TASK-009: Define Typed Domain Errors & Public Sanitization Mapper

- **Status:** Pending
- **User Story:** [US-003](./US-003-core-contracts-and-errors.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `US-001`
- **Target Files:** `packages/core/src/errors/domain-error.ts`, `packages/core/src/errors/http-mapper.ts`, `packages/core/tests/errors.test.ts`

---

## Objective
Establish a consistent typed error hierarchy across core/providers/server that maps failures cleanly to HTTP statuses (`401`, `403`, `404`, `409`, `412`, `422`, `429`, `503`) without leaking internal secrets or private repo details.

## Detailed Implementation Steps
1. Define base `GitDBError` with `code`, `httpStatus`, `retryable`, `retryAfterSeconds?`, `publicMessage`, `cause?`, `details?`.
2. Subclass errors:
   - `ValidationError` (422)
   - `UnauthorizedError` (401)
   - `ForbiddenError` (403)
   - `NotFoundError` (404)
   - `ConflictError` (409 — repo write / SHA / non-fast-forward conflict)
   - `PreconditionFailedError` (412 — client `If-Match` revision mismatch)
   - `RateLimitError` (429 — API quota / route rate limit with `retryAfterSeconds`)
   - `ServiceUnavailableError` (503 — `awaiting-github-setup`, degraded PAT, draining, critical memory pressure)
   - `PreflightFailedError` (409/422), `ConfigurationError` (500/400)
3. Implement `redactSensitiveStrings(input: string)` scrubbing `ghp_`, `github_pat_`, `Authorization: Bearer ...`, and encryption keys, plus `toPublicErrorPayload(err)` producing `{ error: { code, message, retryable, details? } }`.

## Test Plan
- Verify every error subclass maps to the documented HTTP status.
- Verify PAT-shaped tokens or raw GitHub error stack traces injected into `err.cause` never appear in `toPublicErrorPayload(err)`.
