# US-029: Bounded MongoDB Query Filter, Projection, Sort & Update Engine

- **Status:** Pending
- **Phase:** Phase 9 — MongoDB Query, Update & Client SDK Parity
- **Priority:** High (Wave 12 — Track B)
- **Blocked By:** `US-026`, `US-027`
- **Unblocks:** `US-030`
- **Parallelizable With:** `US-028`
- **Packages / Apps:** `packages/core`, `apps/server`, `tests/security`, `tests/performance`

---

## User Story

> **As a** developer accustomed to MongoDB filters, projections, sorting, and update operators,  
> **I want** GitDB to evaluate Mongo-style query filters (`$eq`, `$in`, `$gt`, `$and`, `$or`, `$regex`) and atomic update operators (`$set`, `$unset`, `$inc`, `$push`, `$pull`, `$addToSet`) safely inside bounded index/memory budgets,  
> **So that** applications work with MongoDB ergonomics while never blowing GitHub API rate limits or 512 MB server RAM.

---

## Context & Design Notes
- **Safety & Bound Rules:**
  - Always consult `_id`, unique, secondary, and reverse-ref indexes *first* before bounded document scanning (`maxScanDocs`, `maxApiCallsPerQuery`, configurable in `settings.json`).
  - Strictly block dangerous operators (`$where`, `$function`, `$expr` JS evaluation, unknown `$` operators) and reject unsafe nested-quantifier `$regex` patterns or cap regex length/complexity to prevent ReDoS / NoSQL injection.
  - Project (`select`) server-side to shrink payloads over HTTP.

---

## Acceptance Criteria
1. Index-aware query planner accelerates `_id`, unique, secondary-indexed, and `ref` predicates via `O(1)` / bucket resolution before applying post-filtering, projection (`select`), sorting (`sort`), `skip`, and `limit`.
2. Safe query evaluator supports `$eq`, `$ne`, `$in`, `$nin`, `$gt`, `$gte`, `$lt`, `$lte`, `$exists`, `$size`, safe `$regex`, `$and`, `$or`, `$nor`, and nested dot-notation paths, strictly rejecting `$where` / `$function` / unknown operators (`422`).
3. Update operator engine translates `$set`, `$unset`, `$inc`, `$push`, `$pull`, `$addToSet`, `$min`, `$max`, `$currentDate` through Schema v2 validation, normalization, immutability, unique constraints, and `If-Match` concurrency.
4. REST exposes `POST /api/v1/databases/:db/collections/:col/find`, `/count`, `/insert-many`, `/update-one`, `/update-many`, `/delete-one`, `/delete-many` cleanly bounded under `MemoryPlanner` and scheduler limits.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-096` | Implement index-aware query planner & safe Mongo filter evaluator | Pending | `packages/core/src/query/filter.ts`, `planner.ts` | [TASK-096](./TASK-096-mongo-query-filter-and-planner.md) |
| `TASK-097` | Implement Mongo update operator translator routed through Schema/Indexes | Pending | `packages/core/src/query/update-operators.ts`, `packages/core/src/engine.ts` | [TASK-097](./TASK-097-mongo-update-operators.md) |
| `TASK-098` | Add REST `find`, `count`, `insertMany`, `update*`, `delete*` endpoints | Pending | `apps/server/src/routes/documents.ts`, `openapi.ts` | [TASK-098](./TASK-098-mongo-rest-query-endpoints.md) |
| `TASK-099` | Write query/update security (NoSQL/ReDoS) & 512 MB memory-envelope tests | Pending | `tests/security/`, `tests/performance/` | [TASK-099](./TASK-099-query-security-and-memory-tests.md) |
