# US-028: Indexed Child Lookups (`findByRef`) & Single-Hop `.populate()`

- **Status:** Pending
- **Phase:** Phase 8 — Relations, Referential Integrity & Bounded Hydration
- **Priority:** High (Wave 12 — Track A)
- **Blocked By:** `US-027`
- **Unblocks:** `US-030`, `US-033`
- **Parallelizable With:** `US-029`
- **Packages / Apps:** `packages/core`, `apps/server`, `packages/client`, `examples/express`

---

## User Story

> **As a** developer working with related collections in GitDB,  
> **I want** fast reverse lookups (`findByRef`) and deduplicated single-hop `.populate('ownerId')` hydration with field selection,  
> **So that** reading notes with author metadata or listing a user's notes executes efficiently without N+1 scans or leaking sensitive fields like `passwordHash`.

---

## Context & Design Notes
- Leveraging the reverse-reference index from `US-027`, listing children belonging to parent `P` reads `P`'s reverse-index file directly (`O(1)`) instead of walking the entire child collection tree!
- `.populate()` deduplicates distinct target parent IDs on a page, fetches them via `Buffer` LRU cache & `OperationScheduler`, honors caller `select` projections, checks caller read permissions (`documents:read` / RBAC) on target collections, and caps max populated IDs per request (`maxPopulateIds`, e.g., 50).

---

## Acceptance Criteria
1. `GET /api/v1/databases/:db/collections/:collection/documents/:id/references/:childCollection` resolves paginated referencing children via reverse-reference index.
2. `GET /api/v1/.../documents/:id?populate=...` and SDK `.populate(path, { select? })` hydrate single-hop object & array `ref` fields cleanly using deduplicated batch reads and respecting target collection read authorization.
3. `examples/express` Notes model declares `ref: 'app_users'` (`onDelete: 'cascade'`) and populates author metadata cleanly without exposing `passwordHash`.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-093` | Implement `findByRef` reverse-reference child listing endpoint & SDK method | Pending | `packages/core/src/engine.ts`, `apps/server/src/routes/documents.ts`, `packages/client/src/` | [TASK-093](./TASK-093-reverse-lookup-endpoint-and-sdk.md) |
| `TASK-094` | Implement deduplicated bounded `.populate()` in engine, server & SDK | Pending | `packages/core/src/relations/populate.ts`, `apps/server/`, `packages/client/` | [TASK-094](./TASK-094-bounded-populate-hydration.md) |
| `TASK-095` | Write relation integration tests & upgrade Express Notes with `ref` + `populate` | Pending | `examples/express/`, `tests/integration/relations.test.ts` | [TASK-095](./TASK-095-relations-tests-and-express-upgrade.md) |
