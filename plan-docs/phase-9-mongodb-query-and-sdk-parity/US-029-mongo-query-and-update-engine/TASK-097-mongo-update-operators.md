# TASK-097: Implement Mongo Update Operators Through Schema & Index Engine

- **Status:** Pending
- **User Story:** [US-029](./US-029-mongo-query-and-update-engine.md)
- **Phase:** Phase 9 — MongoDB Query, Update & Client SDK Parity
- **Blocked By:** `TASK-096`
- **Target Files:** `packages/core/src/query/update-operators.ts`, `packages/core/src/engine.ts`, `packages/core/tests/query.test.ts`

---

## Objective
Translate MongoDB atomic update operator documents (`$set`, `$unset`, `$inc`, `$push`, `$pull`, `$addToSet`, `$min`, `$max`, `$currentDate`) into validated document state and atomic batch commits.

## Detailed Implementation Steps
1. Implement `applyMongoUpdate(currentDoc, updateSpec)` supporting nested dot-notation paths and explicit operator validation:
   - Disallow mixing plain replacement fields with `$` operators cleanly per Mongo semantics (`422` if mixed).
   - Reject modifying immutable `_id`, `createdAt`, or `immutable: true` fields (`422 immutable_field`).
2. Route updated document through Schema v2 normalization & validation, unique/secondary index delta computation, relation existence & reverse-index updates, and `applyBatch` under `withLocks`.
3. Add `GitDBEngine.updateOneByFilter`, `updateManyByFilter` (bounded max docs per batch), `insertMany` (atomic batch within max ops cap), and `deleteOneByFilter` / `deleteManyByFilter` (bounded).

## Test Plan
- Engine tests: `$inc`, `$push`/`$pull`/`$addToSet` deduplication, `$unset` removing optional field while rejecting required field unset (`422`), `$set` triggering unique `409` or `ref` `422` validation, and bounded `insertMany` / `updateMany` / `deleteMany` atomic rollbacks on conflict.
