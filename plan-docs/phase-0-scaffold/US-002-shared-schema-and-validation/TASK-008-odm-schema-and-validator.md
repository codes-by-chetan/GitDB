# TASK-008: Implement ODM `Schema` Definition, Serialization & Validator

- **Status:** Pending
- **User Story:** [US-002](./US-002-shared-schema-and-validation.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `TASK-007`
- **Target Files:** `packages/schema/src/schema.ts`, `packages/schema/src/validator.ts`, `packages/schema/src/index.ts`, `packages/schema/tests/schema.test.ts`

---

## Objective
Implement the Mongoose-inspired `Schema` DSL, JSON serialization for `.gitdb/schemas/<collection>.json`, and deterministic validation for create, partial patch, and full replace operations.

## Detailed Implementation Steps
1. Design `SchemaDefinition` supporting concise (`age: Number`) and detailed (`{ type: String, required: true, enum: [...], minLength, maxLength, match, default, min, max }`) field specs, arrays, nested sub-schemas, `strict` mode (`'throw' | 'strip' | 'allow'`, defaulting to strict unknown-field rejection when schema is registered), and `timestamps: true`.
2. Implement `Schema` class with `toSerializableSchema()` and `Schema.fromJSON(json)` so schemas stored in `.gitdb/schemas/<collection>.json` are versioned, human-readable JSON (no executable functions persisted in repo!).
3. Implement validation engine:
   - `validateCreate(schema, payload)`: applies defaults, checks required fields, validates types/constraints, rejects invalid types/unknown fields (when strict).
   - `validateReplace(schema, payload)`: full-document validation (required fields enforced).
   - `validatePatch(schema, partialPayload)`: validates only provided paths/fields against schema rules (and merges/validates resulting full document on server before write!).
4. Return structured field-level validation issues (`[{ path, code, message }]`) suitable for `422 Unprocessable Entity` responses.

## Test Plan
- Test primitives, nested objects, typed arrays, defaults, enums, numeric/string bounds, partial `PATCH` validation, and round-trip `toSerializableSchema()` -> `fromJSON()`.
