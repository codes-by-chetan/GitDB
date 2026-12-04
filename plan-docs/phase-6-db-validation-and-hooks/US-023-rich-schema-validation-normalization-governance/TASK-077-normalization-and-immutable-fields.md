# TASK-077: Wire Pre-Validation Normalization & `immutable` Enforcement

- **Status:** Pending
- **User Story:** [US-023](./US-023-rich-schema-validation-normalization-governance.md)
- **Phase:** Phase 6 — DB-Level Validation v2, Normalization & Model Lifecycle Hooks
- **Blocked By:** `TASK-076`
- **Target Files:** `packages/schema/src/validator.ts`, `packages/core/src/engine.ts`, `packages/client/src/model.ts`

---

## Objective
Apply declarative normalization before constraint/validation checks and prevent post-creation modification of immutable fields.

## Detailed Implementation Steps
1. Apply string transforms (`trim`, `lowercase`, `uppercase`) recursively inside `validateCreate`, `validatePatch`, and `validateReplace` *before* checking `minLength`, `maxLength`, `enum`, `format`, and `match`.
2. Pass `{ existingDocument }` into server `validateReplace` / `validatePatch` inside `GitDBEngine.mutateDocument`:
   - For any field with `immutable: true`, allow omission on `PATCH` or identical value on `PATCH`/`PUT`, and emit `{ path, code: 'immutable_field' }` validation issue whenever the normalized incoming value differs from `existingDocument[field]`.
3. Update TypeScript `InferFields<TSchema>` in `packages/client/src/model.ts` so `nullable: true` and `immutable` reflect accurate field typing.

## Test Plan
- Unit + engine tests: whitespace trimming + lowercase normalization before email `format` check, unchanged immutable field accepted on `PUT`, modified immutable field rejected (`422`) on `PATCH` and `PUT`.
