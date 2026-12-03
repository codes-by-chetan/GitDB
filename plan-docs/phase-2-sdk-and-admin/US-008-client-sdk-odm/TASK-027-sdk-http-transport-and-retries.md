# TASK-027: Implement SDK HTTP Transport, Timeouts & Safe Read Retries

- **Status:** Pending
- **User Story:** [US-008](./US-008-client-sdk-odm.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `US-007`
- **Target Files:** `packages/client/src/http.ts`

---

## Objective
Implement an isomorphic `fetch`-based HTTP client supporting bearer/API-key authentication, per-request `AbortSignal`, configurable timeouts, and jittered retries strictly limited to safe `GET` requests.

## Detailed Implementation Steps
1. Validate `endpoint` URL on construction (normalize trailing slashes, warn or enforce HTTPS in non-localhost production config).
2. Attach `Authorization: Bearer <apiKey>` and `Content-Type: application/json`, plus `If-Match` when `revision` is supplied.
3. Combine caller `signal?: AbortSignal` with `AbortSignal.timeout(timeoutMs)` using `AbortSignal.any(...)` so caller cancellation aborts immediately.
4. Retry logic:
   - Retry **only** `GET` requests on transient `502`/`503`/`504` or `429` (respecting `Retry-After`) up to `maxReadRetries` (default `2`) with exponential backoff + jitter.
   - **Never** automatically retry `POST` / `PATCH` / `PUT` / `DELETE` so timed-out mutations cannot cause unintended duplicate writes.

## Verification
- Unit test caller abort, timeout expiration, `429` retry-after wait on `GET`, and zero retries on `POST`/`PATCH` timeouts.
