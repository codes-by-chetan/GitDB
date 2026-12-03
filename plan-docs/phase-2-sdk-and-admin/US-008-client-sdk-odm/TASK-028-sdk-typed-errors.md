# TASK-028: Implement Typed SDK Error Hierarchy

- **Status:** Pending
- **User Story:** [US-008](./US-008-client-sdk-odm.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `US-003`
- **Target Files:** `packages/client/src/errors.ts`

---

## Objective
Map server error responses (`401`, `403`, `404`, `409`, `412`, `422`, `429`, `503`) and network/timeout errors to clean `instanceof`-checkable TypeScript error classes.

## Detailed Implementation Steps
1. Export `GitDBClientError` base class with `status`, `code`, `retryable`, `retryAfterSeconds`, `details`.
2. Subclasses: `GitDBAuthError` (401/403), `GitDBNotFoundError` (404), `GitDBConflictError` (409), `GitDBPreconditionError` (412), `GitDBValidationError` (422, carrying field issues), `GitDBRateLimitError` (429), `GitDBUnavailableError` (503), `GitDBTimeoutError`.
3. Parse server JSON error payload defensively (handling non-JSON proxy `502`/`504` responses gracefully).
