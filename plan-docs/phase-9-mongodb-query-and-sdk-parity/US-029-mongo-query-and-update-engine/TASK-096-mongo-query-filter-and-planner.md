# TASK-096: Implement Index-Aware Query Planner & Safe Filter Evaluator

- **Status:** Pending
- **User Story:** [US-029](./US-029-mongo-query-and-update-engine.md)
- **Phase:** Phase 9 — MongoDB Query, Update & Client SDK Parity
- **Blocked By:** `US-026`, `US-027`
- **Target Files:** `packages/core/src/query/filter.ts`, `packages/core/src/query/planner.ts`, `packages/core/tests/query.test.ts`

---

## Objective
Evaluate Mongo-compatible filter ASTs safely while picking available unique/secondary/ref indexes first and enforcing strict scan/API call caps.

## Detailed Implementation Steps
1. Implement strict AST parser/validator for Mongo query filters:
   - Reject keys starting with `$` outside the explicit allowlist (`$eq`, `$ne`, `$in`, `$nin`, `$gt`, `$gte`, `$lt`, `$lte`, `$exists`, `$size`, `$regex`, `$options`, `$and`, `$or`, `$nor`).
   - Reject prototype keys (`__proto__`, `constructor`, `prototype`) and cap max AST depth (<= 8) & `$regex` pattern complexity/length.
2. Implement dot-notation field accessor & Mongo-consistent array matching semantics (`{ tags: 'work' }` matches array containing `'work'`).
3. Build query planner inspecting schema indexes/relations (`_id`, unique index, secondary index, reverse `ref` index) to narrow candidate IDs before streaming evaluation, bounded by `maxScanDocs` & `maxApiCallsPerQuery` from `settings.json`.
4. Implement field `projection` (`select` inclusion/exclusion rules, always handling `_id` consistently) and deterministic in-memory bounded top-K `sort` + `skip` + `limit`.

## Test Plan
- Unit tests for every operator (`$eq`..`$regex`, `$and`/`$or`/`$nor`, array dot-paths, projections, multi-field sorting), index-hit vs bounded-scan planner tests, and explicit `QUERY_SCAN_LIMIT_EXCEEDED` error when unindexed scans exceed configured caps.
