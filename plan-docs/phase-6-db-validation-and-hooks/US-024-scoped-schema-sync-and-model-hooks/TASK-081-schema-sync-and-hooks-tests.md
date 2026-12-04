# TASK-081: Write Verification Suite for Schema v2, Sync & Lifecycle Hooks

- **Status:** Pending
- **User Story:** [US-024](./US-024-scoped-schema-sync-and-model-hooks.md)
- **Phase:** Phase 6 — DB-Level Validation v2, Normalization & Model Lifecycle Hooks
- **Blocked By:** `TASK-079`, `TASK-080`
- **Target Files:** `tests/integration/schema-v2-hooks.test.ts`, `packages/schema/tests/schema.test.ts`

---

## Objective
Verify end-to-end compatibility across client `Schema` hooks, server `schemas:write` synchronization, DB-side v2 validation/normalization, and Admin UI compatibility.

## Detailed Implementation Steps
1. Add end-to-end integration test (`tests/integration/schema-v2-hooks.test.ts`) creating a client `Schema` with `trim`, `lowercase`, `format: 'email'`, `immutable: true`, and `pre('save')` slug generation.
2. Sync schema with `db.syncSchemas()`, assert unauthenticated / missing-`schemas:write` key fails `403`, then send direct raw HTTP `POST`/`PATCH` without SDK verifying GitDB server itself normalizes and enforces `immutable` & formats.
3. Verify schema survives simulated cold-start server restart from `.gitdb/databases/<db>/schemas/*.json`.

## Test Plan
- Run unit + integration tests via `pnpm test` plus lint/typecheck across `packages/schema`, `packages/client`, and `apps/server`.
