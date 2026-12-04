# TASK-080: Implement Mongoose-Style `schema.pre()` & `schema.post()` Lifecycle Hooks

- **Status:** Pending
- **User Story:** [US-024](./US-024-scoped-schema-sync-and-model-hooks.md)
- **Phase:** Phase 6 — DB-Level Validation v2, Normalization & Model Lifecycle Hooks
- **Blocked By:** `US-023`
- **Target Files:** `packages/schema/src/hooks.ts`, `packages/schema/src/schema.ts`, `packages/client/src/model.ts`

---

## Objective
Provide familiar Mongoose-style `pre` and `post` model hooks while declaring schemas so cross-cutting business logic (password hashing, slug derivation, audit callbacks, response enrichment) executes consistently on every model operation.

## Detailed Implementation Steps
1. Define typed `SchemaHookName = 'validate' | 'save' | 'create' | 'updateOne' | 'findOneAndUpdate' | 'deleteOne' | 'find' | 'findOne'` and clean hook context (`document`, `filter`, `update`, `operation`, `isNew`, `result`).
2. Add `schema.pre(hook, handler)` and `schema.post(hook, handler)` (chainable!) storing handlers in a non-serialized registry (`WeakMap` or non-serialized field on `Schema`) so `toSerializableSchema()` remains 100% pure JSON.
3. Support both async promise-returning hooks (`async (ctx) => { ... }`) and optional Mongoose-style `(next)` callback signature if needed — cleanly typed without `any`.
4. Execute hooks cleanly inside `@gitdb/client` `Model` pipeline:
   - `pre('validate')` -> client validation -> `pre('save')` / `pre('create')` -> HTTP request -> `post('save')` / `post('create')` (if `pre` throws, abort before any network write!).
   - Updates: `pre('updateOne' | 'findOneAndUpdate')` -> HTTP request -> `post(...)`.
   - Reads/Deletes: symmetric `pre` / `post` execution around HTTP response.

## Test Plan
- Unit tests in `packages/schema/tests/` and `packages/client/tests/`: verify hook registration chaining, exact `pre -> validate -> save -> HTTP -> post` execution order, aborted write when `pre` hook throws, payload mutation (e.g. computing slug or hashing password in `pre('save')`), and `toSerializableSchema()` omits callbacks.
