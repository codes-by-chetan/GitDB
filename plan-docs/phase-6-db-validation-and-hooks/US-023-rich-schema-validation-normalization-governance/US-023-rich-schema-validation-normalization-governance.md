# US-023: Rich Schema Validators, Normalization, Immutability & Governance

- **Status:** Pending
- **Phase:** Phase 6 — DB-Level Validation v2, Normalization & Model Lifecycle Hooks
- **Priority:** High (Wave 9 — Track B)
- **Blocked By:** `US-020`
- **Unblocks:** `US-024`, `US-025`, `US-027`
- **Parallelizable With:** `US-022`, `US-032`
- **Packages / Apps:** `packages/schema`, `packages/core`, `packages/client`, `apps/server`

---

## User Story

> **As a** developer using GitDB schemas as my database contract,  
> **I want** rich DB-level validation primitives (`trim`, `lowercase`, `uppercase`, `immutable`, `format`, `integer`, cross-field rules) and strict vs. flex collection governance,  
> **So that** malformed, unnormalized, or unauthorized schema-bypassing writes are rejected cleanly by GitDB itself before touching Git history.

---

## Context & Design Notes
- Currently `Schema` only checks basic types, min/max, enum, regex, and unknown-key `strict` mode; collections with no registered schema silently accept any document (`Unconstrained` / `Flex`).
- Schema v2 remains 100% backward-compatible with `version: 1` `.gitdb/schemas/*.json` files while unlocking field transforms, immutability, built-in formats, and declarative cross-field invariants (zero `eval`/`Function` execution on the server).

---

## Acceptance Criteria
1. `@gitdb/schema` supports `version: 2` (`trim`, `lowercase`, `uppercase`, `immutable`, `integer`, `minItems`, `maxItems`, `format: 'email' | 'url' | 'uuid' | 'objectid' | 'iso-date'`, nested `additionalProperties`, and declarative JSON-safe cross-field rules).
2. Field normalization executes consistently **before** validation, unique key hashing, and commit persistence on both server and client.
3. Attempting to mutate an `immutable: true` field on `PATCH` or `PUT` fails with `422 immutable_field`.
4. `.gitdb/settings.json` supports `schemaMode: 'flex' | 'strict'` (configurable globally or per database) plus an admin compliance-audit endpoint scanning existing documents against an updated schema.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-076` | Extend `@gitdb/schema` to Schema v2 validators, formats, normalization & rules | Pending | `packages/schema/src/schema.ts`, `validator.ts`, `tests/` | [TASK-076](./TASK-076-schema-v2-validators-and-rules.md) |
| `TASK-077` | Wire pre-validation normalization and `immutable` enforcement in Core & Client | Pending | `packages/schema/src/validator.ts`, `packages/core/src/engine.ts` | [TASK-077](./TASK-077-normalization-and-immutable-fields.md) |
| `TASK-078` | Implement `schemaMode: 'flex' | 'strict'` governance & compliance audit endpoint | Pending | `packages/core/src/storage/repo-files.ts`, `apps/server/src/routes/` | [TASK-078](./TASK-078-schema-governance-and-compliance-audit.md) |
