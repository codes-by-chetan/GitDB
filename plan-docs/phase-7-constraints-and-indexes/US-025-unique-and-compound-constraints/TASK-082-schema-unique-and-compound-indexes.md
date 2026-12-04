# TASK-082: Add Unique & Compound Index Schema Syntax in `@gitdb/schema`

- **Status:** Pending
- **User Story:** [US-025](./US-025-unique-and-compound-constraints.md)
- **Phase:** Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
- **Blocked By:** `US-020`, `US-023`
- **Target Files:** `packages/schema/src/schema.ts`, `packages/schema/src/index.ts`, `packages/schema/tests/schema.test.ts`

---

## Objective
Allow developers to declare single-field unique keys (`unique: true`), non-unique indexes (`index: true`), sparse/case-insensitive flags, and compound indexes cleanly on `Schema`.

## Detailed Implementation Steps
1. Extend `FieldOptionsInput` with `unique?: boolean`, `index?: boolean`, `sparse?: boolean`, `caseInsensitive?: boolean`.
2. Add `schema.index(fields: Record<string, 1 | -1>, options?: { unique?: boolean; sparse?: boolean; caseInsensitive?: boolean; name?: string })` supporting compound keys (e.g. `{ tenantId: 1, email: 1 }`).
3. Normalize both field-level flags and `schema.index(...)` calls into a canonical `SerializedIndexDefinition[]` persisted cleanly in `SerializedSchema.indexes`.
4. Reject invalid index targets (unknown fields when `strict !== 'allow'`, unsupported object/array fields for unique hashes, reserved `_id` duplicate declarations).

## Test Plan
- Schema unit tests verifying `unique`, `index`, compound index normalization, deterministic auto-generated index names, JSON round-tripping (`toSerializableSchema`/`fromJSON`), and invalid index field rejections.
