# TASK-012: Implement GitHub REST Client Wrapper & Error Mapper

- **Status:** Pending
- **User Story:** [US-004](./US-004-github-api-provider.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `US-003`
- **Target Files:** `packages/provider-github/src/client.ts`, `packages/provider-github/tests/client.test.ts`

---

## Objective
Build a lightweight, typed GitHub REST API wrapper (native `fetch` or minimal Octokit core) with strict timeouts, rate-header extraction, and domain-error normalization.

## Detailed Implementation Steps
1. Restrict base URL strictly to `https://api.github.com` (or validated GitHub API allowlist if configurable) to prevent SSRF.
2. Set explicit headers (`Accept: application/vnd.github+json`, `X-GitHub-Api-Version`, `User-Agent`, `Authorization: Bearer <pat>`) and pass `AbortSignal.timeout(requestTimeoutMs)`.
3. Parse response headers on every response (including `4xx`/`5xx`): `x-ratelimit-limit`, `x-ratelimit-remaining`, `x-ratelimit-reset`, `retry-after`, and forward telemetry to an optional `onRateTelemetry` callback (wired to `OperationScheduler` in Phase 3).
4. Map GitHub HTTP statuses cleanly:
   - `401` -> `UnauthorizedError` (mark token invalid/revoked)
   - `403` with rate-limit/secondary message or `429` -> `RateLimitError` (preserving `Retry-After`)
   - `403` permission denied -> `ForbiddenError`
   - `404` -> `NotFoundError`
   - `409` / `422` SHA mismatch -> `ConflictError`
   - `5xx` / timeout -> `ServiceUnavailableError` (tagged retryable only for safe reads, never blindly for creates!)
5. Never attach `Authorization` headers or raw token strings to thrown errors.

## Test Plan
- Mock HTTP responses (401, 403 rate limit vs permission, 404, 409, 422, 429, 502, abort timeout) and verify mapped error classes, extracted headers, and token redaction.
