# US-002: Shared Schema Package, ID/Path Validation & Security Guards

- **Status:** Pending
- **Phase:** Phase 0 — Scaffold
- **Priority:** Critical (Wave 1 Foundation)
- **Blocked By:** `US-001`
- **Unblocks:** `US-004`, `US-006`, `US-008`
- **Parallelizable With:** `US-003`
- **Package:** `packages/schema` (`@gitdb/schema`)

---

## User Story

> **As a** GitDB server and SDK developer,  
> **I want** a shared `@gitdb/schema` library that generates/validates ObjectIds, derives deterministic sharded paths, sanitizes unsafe payloads, and enforces Mongoose-inspired schemas,  
> **So that** both client validation and mandatory server-side validation share one deterministic source of truth.

---

## Context & Spec Traceability
- [Section 5.1 — Document IDs](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L196-L204)
- [Section 5.2 — Document representation](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L206-L218)
- [Section 5.3 — Path derivation](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L220-L240)
- [Section 8 — Client SDK / ODM](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L343-L372)
- [Section 16 — Security requirements (validation & prototype pollution)](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L639)

---

## Acceptance Criteria
1. ObjectIds are generated via `bson` (`new ObjectId().toHexString()`), validated against `/^[0-9a-f]{24}$/`, and `_id` modification is rejected on updates/replacements.
2. `documentPath(collection, id, layout)` validates collection names (`/^[a-z][a-z0-9_-]{0,63}$/`) and IDs strictly, defaults to `sha256-prefix-1x2`, and supports `sha256-prefix-2x2`.
3. Payload guards reject `__proto__`, `constructor`, `prototype`, excessive nesting depth, and documents exceeding configurable size limits.
4. `Schema` supports field types (`String`, `Number`, `Boolean`, `Date`, `Array`, `Object`), `required`, `default`, `enum`, `min`/`max`, nested objects, and serializes cleanly to/from `.gitdb/schemas/<collection>.json`.
5. Comprehensive unit tests cover valid/invalid IDs, path traversal attempts, prototype pollution, and schema edge cases.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-005` | Implement ObjectId generation and validation | Pending | `packages/schema/src/object-id.ts` | [TASK-005](./TASK-005-objectid-generation-and-validation.md) |
| `TASK-006` | Implement deterministic path derivation and collection validation | Pending | `packages/schema/src/paths.ts` | [TASK-006](./TASK-006-path-derivation-and-collection-allowlist.md) |
| `TASK-007` | Implement prototype-pollution, depth, size, and reserved-field guards | Pending | `packages/schema/src/guards.ts` | [TASK-007](./TASK-007-payload-guards-and-reserved-fields.md) |
| `TASK-008` | Implement ODM Schema definition, JSON serialization, and validator | Pending | `packages/schema/src/schema.ts`, `packages/schema/src/validator.ts` | [TASK-008](./TASK-008-odm-schema-and-validator.md) |
