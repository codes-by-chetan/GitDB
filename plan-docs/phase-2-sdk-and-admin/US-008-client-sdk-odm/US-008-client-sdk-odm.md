# US-008: Mongoose-Inspired TypeScript Client SDK

- **Status:** Pending
- **Phase:** Phase 2 — SDK and Dashboard
- **Priority:** High (Wave 5 — Track A)
- **Blocked By:** `US-002`, `US-003`, `US-007`
- **Unblocks:** `US-011`
- **Parallelizable With:** `US-009`, `US-010`, `US-012`, `US-013`, `US-014`, `US-015`
- **Package:** `packages/client` (`@gitdb/client`)

---

## User Story

> **As a** TypeScript/JavaScript application developer,  
> **I want** a thin Mongoose-inspired `@gitdb/client` SDK communicating strictly with the central GitDB server,  
> **So that** I can define schemas/models and run type-safe CRUD with collision-free revision metadata, timeouts, abort signals, and typed errors without touching GitHub directly.

---

## Context & Spec Traceability
- [Section 8 — Client SDK / ODM](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L343-L372)
- [Section 22 — Phase 2](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L756-L760)

---

## Acceptance Criteria
1. `new GitDB({ endpoint, apiKey, timeoutMs?, retries? })` communicates exclusively with GitDB's HTTP server (zero GitHub URLs or PAT handling).
2. `db.model(name, schema)` supports `create`, `findById`, `updateById`, `replaceById`, `deleteById`, and bounded `list({ limit, cursor })` — explicitly NOT promising `find()`, `findOne()`, `updateMany()`, or aggregation.
3. Revision metadata is exposed cleanly without colliding with user fields (e.g., returned result envelope or non-enumerable/typed metadata property — document explicitly and ensure user fields named `revision` never collide!).
4. Local schema pre-validation runs optionally using `@gitdb/schema` while server validation remains authoritative.
5. Typed errors, `AbortSignal`, request timeouts, and bounded safe retries ONLY on idempotent `GET` requests (never retrying non-idempotent creates blindly) are unit and integration tested.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-027` | Implement SDK HTTP transport, timeouts, AbortSignal, and safe read retries | Pending | `packages/client/src/http.ts` | [TASK-027](./TASK-027-sdk-http-transport-and-retries.md) |
| `TASK-028` | Implement typed SDK error hierarchy and response parser | Pending | `packages/client/src/errors.ts` | [TASK-028](./TASK-028-sdk-typed-errors.md) |
| `TASK-029` | Implement `GitDB` class, `Model` CRUD, and collision-free revision shape | Pending | `packages/client/src/gitdb.ts`, `packages/client/src/model.ts` | [TASK-029](./TASK-029-sdk-models-schemas-and-revisions.md) |
| `TASK-030` | Write SDK unit and Fastify-backed integration tests | Pending | `packages/client/tests/*.test.ts` | [TASK-030](./TASK-030-sdk-unit-and-integration-tests.md) |
