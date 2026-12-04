# US-030: Mongoose-Style `@gitdb/client` QueryBuilder, Model & Document Parity

- **Status:** Pending
- **Phase:** Phase 9 — MongoDB Query, Update & Client SDK Parity
- **Priority:** High (Wave 13 — Track A)
- **Blocked By:** `US-024`, `US-028`, `US-029`
- **Unblocks:** `US-033`
- **Parallelizable With:** `US-033` (`TASK-109`..`111` UI)
- **Packages / Apps:** `packages/client`, `examples/express`, `tests/integration`

---

## User Story

> **As a** TypeScript/Node.js developer migrating from Mongoose / MongoDB,  
> **I want** `@gitdb/client` models to provide `find`, `findOne`, `insertMany`, `updateOne`, `findOneAndUpdate`, `deleteOne`, `countDocuments`, `exists`, chainable `.select().sort().limit().skip().populate().exec()`, and `new Model(doc).save()`,  
> **So that** backend services read and write naturally like Mongoose while gaining GitDB's optimistic revisions and Git persistence.

---

## Context & Design Notes
- Preserves collision-free `DocumentRecord<T>` metadata access (`.revision`, `.path`) alongside convenient Mongoose methods (`QueryBuilder<T>` implementing `PromiseLike<T>` so both `await Model.find(...).limit(10)` and `.exec()` work cleanly!).
- Executes `pre`/`post` lifecycle hooks (`US-024`) seamlessly across `create`, `save`, `find`, `findOne`, `updateOne`, `findOneAndUpdate`, and `deleteOne`.

---

## Acceptance Criteria
1. `Model` implements `create`, `insertMany`, `find`, `findOne`, `findById`, `exists`, `countDocuments`, `updateOne`, `updateMany`, `findOneAndUpdate`, `findByIdAndUpdate`, `replaceOne`, `deleteOne`, `deleteMany`, `findByIdAndDelete`, and `findByUnique`.
2. Chainable `QueryBuilder` implements `.select()`, `.sort()`, `.limit()`, `.skip()`, `.populate()`, `.bypassCache()`, `.withRevision()` / `.exec()`, and thenable `await` execution.
3. Optional `DocumentInstance` (`const doc = new User({ ... }); await doc.save();`) tracks `revision` (`ETag`) cleanly for optimistic saves & `.deleteOne()`.
4. `examples/express` uses idiomatic Mongoose-style `@gitdb/client` queries and `pre('save')` hooks cleanly end-to-end.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-100` | Implement Mongoose `Model` methods & chainable `QueryBuilder` in `@gitdb/client` | Pending | `packages/client/src/model.ts`, `query-builder.ts` | [TASK-100](./TASK-100-client-mongoose-querybuilder.md) |
| `TASK-101` | Add `DocumentInstance` wrapper (`new Model()`, `.save()`) with hook integration | Pending | `packages/client/src/document-instance.ts`, `model.ts` | [TASK-101](./TASK-101-client-document-instance-and-hooks.md) |
| `TASK-102` | Write `@gitdb/client` parity test suite & upgrade Express example code | Pending | `packages/client/tests/`, `examples/express/`, `tests/integration/` | [TASK-102](./TASK-102-sdk-parity-tests-and-express-refactor.md) |
