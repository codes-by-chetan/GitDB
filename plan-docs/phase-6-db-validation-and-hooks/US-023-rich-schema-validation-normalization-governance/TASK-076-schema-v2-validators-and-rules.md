# TASK-076: Extend `@gitdb/schema` to Schema v2 Validators, Formats & Rules

- **Status:** Pending
- **User Story:** [US-023](./US-023-rich-schema-validation-normalization-governance.md)
- **Phase:** Phase 6 — DB-Level Validation v2, Normalization & Model Lifecycle Hooks
- **Blocked By:** `US-020`
- **Target Files:** `packages/schema/src/schema.ts`, `packages/schema/src/validator.ts`, `packages/schema/tests/schema.test.ts`

---

## Objective
Add expressive, strictly JSON-serializable Mongoose-like validation rules to `@gitdb/schema` while maintaining seamless `version: 1` compatibility.

## Detailed Implementation Steps
1. Extend `FieldOptionsInput` & `SerializedField`:
   - String options: `trim?: boolean`, `lowercase?: boolean`, `uppercase?: boolean`, `format?: 'email' | 'url' | 'uuid' | 'objectid' | 'iso-date'`.
   - Number options: `integer?: boolean`.
   - Array options: `minItems?: number`, `maxItems?: number` (keep alias support for `minLength`/`maxLength` cleanly).
   - Common options: `immutable?: boolean`, `nullable?: boolean`.
   - Object options: `additionalProperties?: boolean` (per nested subdocument).
2. Add safe declarative cross-field rules on `SchemaOptions.rules` (e.g. `atLeastOneOf`, `mutuallyExclusive`, `lteField` / `gteField` like `endDate >= startDate`) using fixed operators only (zero `eval` or arbitrary JS strings).
3. Update `toSerializableSchema()` and `Schema.fromJSON()` cleanly so v1 schemas continue deserializing identically.
4. Ensure any custom regex (`match`) validates bounded pattern safety against catastrophic backtracking risks.

## Test Plan
- Schema serialization/deserialization round-trip tests (`v1` & `v2`), format validation tests (`email`, `url`, `uuid`, `objectid`), `integer` rejection on floats, `minItems`/`maxItems`, nested `additionalProperties`, and cross-field rule failure reporting.
