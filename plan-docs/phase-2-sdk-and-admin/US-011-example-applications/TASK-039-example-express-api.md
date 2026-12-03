# TASK-039: Build `examples/express` Backend Integration Example

- **Status:** Pending
- **User Story:** [US-011](./US-011-example-applications.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `US-008`
- **Target Files:** `examples/express/package.json`, `examples/express/src/server.ts`, `examples/express/README.md`

---

## Objective
Show how a traditional Express application wraps `@gitdb/client` behind its own API endpoints without exposing GitDB API keys to browsers.

## Detailed Implementation Steps
1. Create an Express server with `/users` CRUD routes calling `@gitdb/client`.
2. Map `GitDBValidationError`, `GitDBNotFoundError`, `GitDBPreconditionError`, `GitDBRateLimitError` into clean Express HTTP responses.
3. Document `If-Match` header pass-through and `.env` usage.
