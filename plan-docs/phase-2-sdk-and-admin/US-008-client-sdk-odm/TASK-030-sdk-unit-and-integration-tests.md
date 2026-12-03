# TASK-030: Write SDK Unit & Fastify-Backed Integration Tests

- **Status:** Pending
- **User Story:** [US-008](./US-008-client-sdk-odm.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `TASK-029`
- **Target Files:** `packages/client/tests/sdk-unit.test.ts`, `tests/integration/sdk-server.test.ts`

---

## Objective
Verify the complete SDK API surface both standalone (mock `fetch`) and end-to-end against a real Fastify GitDB server instance.

## Detailed Implementation Steps
1. Unit tests: schema pre-validation, user field literally named `"revision"` preserved without colliding with Git blob revision, error class mapping, abort signals, `GET` retry vs `POST` non-retry.
2. Integration tests (`tests/integration/sdk-server.test.ts`): spin up `apps/server` against mocked GitHub provider, issue scoped API key, execute `User.create`, `User.findById`, `User.updateById` (passing revision and testing stale-revision `GitDBPreconditionError`), `User.list`, and `User.deleteById`.
