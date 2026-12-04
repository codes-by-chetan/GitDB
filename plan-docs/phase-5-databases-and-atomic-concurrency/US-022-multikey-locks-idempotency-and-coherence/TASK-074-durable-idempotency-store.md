# TASK-074: Implement Bounded Persistent Idempotency & Reconciliation

- **Status:** Pending
- **User Story:** [US-022](./US-022-multikey-locks-idempotency-and-coherence.md)
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Blocked By:** `US-021`
- **Target Files:** `packages/core/src/concurrency/idempotency.ts`, `packages/core/src/engine.ts`, `packages/core/tests/concurrency.test.ts`

---

## Objective
Prevent duplicate document creations when clients retry timed-out requests across transient network blips or server restarts.

## Detailed Implementation Steps
1. Extract idempotency logic from `GitDBEngine` into bounded `IdempotencyManager`:
   - Stores bounded in-memory entries + optional JSON file snapshot under host `GITDB_DATA_DIR/idempotency.json` (or bounded `.gitdb/idempotency/` bucket) recording `{ key, db, collection, docId, payloadHash, commitSha, expiresAt }`.
   - Reject mismatching payload reuse with the same `Idempotency-Key` (`409` / `422 IDEMPOTENCY_PAYLOAD_MISMATCH`).
2. Add deterministic uncertain-write reconciliation: if a write created `docId` before process crash/restart or HTTP timeout, subsequent retry with same `Idempotency-Key` calls `reconcileDocument` to return the committed record instead of creating a duplicate!
3. Cap max retained entries & TTL (default 24h / 2,000 entries) so memory and disk stay bounded.

## Test Plan
- Integration test simulating write timeout -> server restart -> client retry with identical `Idempotency-Key` verifying exact original `_id` returned (no duplicate doc), plus mismatching body rejection test.
