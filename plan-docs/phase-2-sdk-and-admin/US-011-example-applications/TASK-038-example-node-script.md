# TASK-038: Build `examples/node` Standalone Script Example

- **Status:** Pending
- **User Story:** [US-011](./US-011-example-applications.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `US-008`
- **Target Files:** `examples/node/package.json`, `examples/node/src/index.ts`, `examples/node/README.md`

---

## Objective
Provide a minimal standalone TypeScript script showing full lifecycle CRUD and `GitDBPreconditionError` handling.

## Detailed Implementation Steps
1. Initialize `examples/node` reading `GITDB_URL` and `GITDB_API_KEY`.
2. Define a `User` schema, execute `create`, `findById`, `updateById` (demonstrating stale-revision catch + retry after re-reading), `list`, and `deleteById`.
3. Include README showing setup prerequisites without any real secrets.
