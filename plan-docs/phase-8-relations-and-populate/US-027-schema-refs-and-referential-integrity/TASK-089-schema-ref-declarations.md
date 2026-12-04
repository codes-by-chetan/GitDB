# TASK-089: Add `ref` & `onDelete` Relation Declarations in `@gitdb/schema`

- **Status:** Pending
- **User Story:** [US-027](./US-027-schema-refs-and-referential-integrity.md)
- **Phase:** Phase 8 — Relations, Referential Integrity & Bounded Hydration
- **Blocked By:** `US-023`
- **Target Files:** `packages/schema/src/schema.ts`, `packages/schema/src/validator.ts`, `packages/schema/tests/schema.test.ts`

---

## Objective
Enable schemas to declare typed single and array ObjectId references with explicit referential-integrity policies cleanly serialized to `.gitdb/databases/<db>/schemas/*.json`.

## Detailed Implementation Steps
1. Extend `FieldOptionsInput` & `SerializedField`:
   - `ref?: string | { database?: string; collection: string }` (on `'string'` fields or `'array'` of `'string'` items).
   - `onDelete?: 'restrict' | 'cascade' | 'setNull'` (default `'restrict'`; reject `'setNull'` on `required: true` single refs without `nullable: true` unless inside array!).
2. Auto-enforce valid 24-hex ObjectId format (`isValidObjectId`) on any `ref` field (except `null` when nullable).
3. Add `schema.getRelations()` helper returning normalized `{ fieldPath, targetDatabase?, targetCollection, isArray, onDelete, nullable }[]`.

## Test Plan
- Schema unit tests covering single `ref`, array `[ { type: String, ref: 'tags' } ]`, cross-DB ref validation, rejection of `onDelete: 'setNull'` on non-nullable required refs, and JSON serialization round-trips.
