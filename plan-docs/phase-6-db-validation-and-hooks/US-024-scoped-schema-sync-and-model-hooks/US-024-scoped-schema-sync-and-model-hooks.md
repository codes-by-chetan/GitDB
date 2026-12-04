# US-024: Scoped Schema Sync (`schemas:write`) & Model `pre`/`post` Hooks

- **Status:** Pending
- **Phase:** Phase 6 — DB-Level Validation v2, Normalization & Model Lifecycle Hooks
- **Priority:** High (Wave 10 — Track A)
- **Blocked By:** `US-020`, `US-023`
- **Unblocks:** `US-030`
- **Parallelizable With:** `US-025`, `US-031`
- **Packages / Apps:** `packages/schema`, `packages/client`, `apps/server`

---

## User Story

> **As an** application developer defining Mongoose-style schemas in code,  
> **I want** declarative `pre` / `post` lifecycle hooks on models (`schema.pre('save', ...)`, `schema.post('findOne', ...)`) and opt-in scoped `db.syncSchemas()` support (`schemas:write`),  
> **So that** password hashing, computed timestamps/slugs, audit hooks, and DB-level schema synchronization stay unified without manual Admin UI clicks.

---

## Context & Design Notes
- In `@gitdb/client` & `examples/express`, callers define rich `Schema` models in code, while the server previously only loaded schemas uploaded via Admin UI (`POST /admin/collections`).
- `pre`/`post` middleware callbacks execute deterministically in TypeScript inside `@gitdb/client` around validation, creates, updates, deletes, and reads — and are strictly omitted when serializing `.gitdb/schemas/<collection>.json` to Git (never storing executable code in Git!).
- `schemas:write` API key scope / DB `dbAdmin` role enables safe CI or local startup schema synchronization (`db.syncSchemas()`) with drift detection.

---

## Acceptance Criteria
1. `ApiKeyService` supports opt-in `'schemas:write'` scope cleanly (never granted unless explicitly checked), exposing `PUT /api/v1/databases/:db/collections/:collection/schema` (and `/api/v1/collections/:collection/schema`).
2. `@gitdb/client` exposes `Model.syncSchema()` and `db.syncSchemas({ strategy: 'create-if-missing' | 'update' })` returning `{ created, updated, unchanged, drift }`.
3. `Schema` supports `schema.pre(hook, fn)` and `schema.post(hook, fn)` for `'validate'`, `'save'`, `'create'`, `'updateOne'`, `'findOneAndUpdate'`, `'deleteOne'`, `'find'`, and `'findOne'` with full async sequential order, abort-on-error semantics, and zero leakage into `toSerializableSchema()`.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-079` | Add `schemas:write` scope, Data API schema sync endpoint & `db.syncSchemas()` | Pending | `apps/server/src/auth/api-keys.ts`, `routes/collections.ts`, `packages/client/src/` | [TASK-079](./TASK-079-scoped-schema-sync-api-and-sdk.md) |
| `TASK-080` | Implement Mongoose-style `schema.pre()` & `schema.post()` lifecycle hooks | Pending | `packages/schema/src/schema.ts`, `packages/client/src/model.ts` | [TASK-080](./TASK-080-schema-pre-post-lifecycle-hooks.md) |
| `TASK-081` | Write tests for `schemas:write` auth boundaries, schema drift, and hooks | Pending | `packages/schema/tests/`, `packages/client/tests/`, `apps/server/tests/` | [TASK-081](./TASK-081-schema-sync-and-hooks-tests.md) |
