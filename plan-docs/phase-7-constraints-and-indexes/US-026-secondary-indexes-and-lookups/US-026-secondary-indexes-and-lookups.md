# US-026: Secondary Indexes & O(1) Lookup Endpoints

- **Status:** Pending
- **Phase:** Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
- **Priority:** High (Wave 11 — Track A)
- **Blocked By:** `US-025`
- **Unblocks:** `US-027`, `US-029`, `US-033`
- **Parallelizable With:** None
- **Packages / Apps:** `packages/core`, `apps/server`, `packages/client`, `examples/express`

---

## User Story

> **As a** backend developer using GitDB in production/local apps,  
> **I want** `O(1)` lookup by unique keys and bounded secondary indexes (e.g., `findOne({ email })`, `find({ status: 'active' })`),  
> **So that** authentication and common filtered queries do not require `O(N)` collection scans over GitHub Trees APIs.

---

## Context & Design Notes
- Unique lookups read `.gitdb/databases/<db>/indexes/<col>/uniq_<name>/<shard>/<keyHash>.json` -> read target `_id` document (just 1–2 Git reads / 0 remote reads when LRU-cached!).
- Non-unique secondary indexes (`index: true`) store bounded sharded ID-list buckets (with overflow chain pointers if a bucket grows large, keeping every index blob lightweight within memory caps) updated inside the same `applyBatch` commit as document writes.

---

## Acceptance Criteria
1. Non-unique field and compound secondary indexes (`index: true` or `schema.index(..., { unique: false })`) maintain sharded ID-bucket index files atomically via `applyBatch`.
2. REST API exposes `POST /api/v1/databases/:db/collections/:collection/lookup` (unique exact match returning document + `ETag`, `404` when absent, plus bounded indexed ID-set resolution).
3. `@gitdb/client` adds `Model.findByUnique(...)` and accelerates exact-equality `findOne` / `exists` queries through unique/secondary indexes automatically.
4. `examples/express` switches `app_users` to synced DB-level `unique: true` on `email` and removes its `O(N)` pagination scan from login & signup.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-086` | Implement bounded non-unique secondary index buckets in `packages/core` | Pending | `packages/core/src/indexes/secondary-index.ts`, `packages/core/src/engine.ts` | [TASK-086](./TASK-086-secondary-index-buckets.md) |
| `TASK-087` | Add O(1) unique & indexed lookup API route and client SDK methods | Pending | `apps/server/src/routes/documents.ts`, `packages/client/src/model.ts` | [TASK-087](./TASK-087-indexed-lookup-api-and-sdk.md) |
| `TASK-088` | Upgrade `examples/express` auth to DB-level unique `email` + `O(1)` lookup | Pending | `examples/express/src/models/user.model.ts`, `auth.service.ts`, `tests/` | [TASK-088](./TASK-088-express-unique-email-migration.md) |
