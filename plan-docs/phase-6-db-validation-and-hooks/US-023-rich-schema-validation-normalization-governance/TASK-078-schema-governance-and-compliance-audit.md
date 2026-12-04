# TASK-078: Implement `schemaMode: 'flex' | 'strict'` Governance & Audit Endpoint

- **Status:** Pending
- **User Story:** [US-023](./US-023-rich-schema-validation-normalization-governance.md)
- **Phase:** Phase 6 — DB-Level Validation v2, Normalization & Model Lifecycle Hooks
- **Blocked By:** `TASK-077`
- **Target Files:** `packages/core/src/storage/repo-files.ts`, `packages/core/src/engine.ts`, `apps/server/src/routes/admin-collections.ts`

---

## Objective
Allow operators to require explicit server-side schemas in production (`strict`) while still enabling schema-less prototyping (`flex`) and auditing existing collections for schema drift.

## Detailed Implementation Steps
1. Add `schemaMode?: 'flex' | 'strict'` (default `'flex'` for backward compatibility) to `ServerLimitsSettings` and per-database config in `.gitdb/databases.json`.
2. In `GitDBEngine.createDocument` / `mutateDocument`, when effective `schemaMode === 'strict'` and no schema is registered for `(db, collection)`, reject with `422 SCHEMA_REQUIRED`.
3. Add `POST /admin/databases/:db/collections/:collection/validate` (bounded audit scan over collection pages using cursor & `maxApiCalls` guard) returning `{ scanned, validCount, invalidSamples: [{ _id, issues }] }` before enforcing a stricter schema on live documents.

## Test Plan
- Server route & engine tests: `'flex'` permits unregistered collections, `'strict'` rejects with `422`, and audit endpoint detects non-conforming historical docs cleanly.
