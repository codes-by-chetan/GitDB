# TASK-018: Implement Core CRUD Engine & Crash/Timeout Reconciliation

- **Status:** Pending
- **User Story:** [US-005](./US-005-concurrency-and-write-coordinator.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-016`, `TASK-017`, `US-002`
- **Target Files:** `packages/core/src/engine.ts`, `packages/core/src/documents/service.ts`, `packages/core/tests/engine-crud.test.ts`

---

## Objective
Implement the core `GitDBEngine` coordinating document CRUD, schema validation, deterministic pathing, revision preconditions, cache/state hooks, and timeout reconciliation.

## Detailed Implementation Steps
1. Wire dependencies cleanly via interfaces (`StorageProvider`, optional `DocumentCache`, optional `RepositoryStateTracker`, `SchemaRegistry`, `KeyedAsyncLockManager`, `RepoCommitCoordinator`, `OperationScheduler` pass-through).
2. **`createDocument(collection, payload, options)`:**
   - Validate collection & guard payload (`US-002`); apply registered schema defaults/validation.
   - Generate server-side `_id`, set ISO-8601 UTC `createdAt` & `updatedAt`, derive path via configured layout (`1x2` or `2x2`).
   - Run under `RepoCommitCoordinator`: call `provider.putDocument(path, doc, { kind: 'absent' })`.
   - Support optional `idempotencyKey` coalescing for `createDocument` (bounded short-TTL LRU in memory so concurrent/retried creates with the same key share the first result rather than creating duplicate ObjectIds).
   - On write timeout / uncertain result: never blind-retry create; record operation state and check `provider.getDocument(path)` during reconciliation to report actual outcome safely.
3. **`getDocument(collection, id, options)`:** check cache/freshness hook -> provider `getDocument` -> update cache -> return `{ document, revision }`.
4. **`patchDocument(collection, id, patch, expectedRevision?)` & `replaceDocument(collection, id, payload, expectedRevision?)`:**
   - Acquire document lock -> read current doc -> enforce `expectedRevision` (required by default when `settings.limits.requireIfMatch === true`, throwing `PreconditionFailedError` `412` on missing/mismatched revision) -> merge (`PATCH`) or replace (`PUT`), preserving `_id` & `createdAt` and refreshing `updatedAt` -> validate full resulting document against collection schema -> commit via `RepoCommitCoordinator` with `{ kind: 'revision', revision: current.revision }`.
5. **`deleteDocument(collection, id, expectedRevision?)`** and **`listDocuments(collection, cursor, limit)`** (bounded default/max limit; returns `{ items: Array<{ _id, path, revision? }>, nextCursor? }` from `listPaths` + warm cache without issuing N+1 blob reads).
6. Support serialized `.gitdb/*` control-plane mutations through the same `RepoCommitCoordinator`.

## Test Plan
- Use an in-memory mock `StorageProvider` simulating normal CRUD, SHA conflicts, external edits between read & write, `If-Match` `412` failures, `_id`/`createdAt` immutability, and write-timeout reconciliation (commit succeeded remotely vs failed remotely).
