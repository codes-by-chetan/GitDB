# TASK-094: Implement Deduplicated Bounded `.populate()` Hydration

- **Status:** Pending
- **User Story:** [US-028](./US-028-reverse-lookups-and-bounded-populate.md)
- **Phase:** Phase 8 — Relations, Referential Integrity & Bounded Hydration
- **Blocked By:** `US-027`
- **Target Files:** `packages/core/src/relations/populate.ts`, `packages/core/src/engine.ts`, `apps/server/src/routes/documents.ts`, `packages/client/src/`

---

## Objective
Hydrate `ref` fields cleanly on document reads and queries with single-hop deduplicated fetching, projection support, and quota/authorization safety.

## Detailed Implementation Steps
1. Implement `populateDocuments(records, schema, spec, options)` in `packages/core/src/relations/populate.ts`:
   - Enforce `maxPopulateIds` bound (e.g., 50 unique referenced IDs per request) and single-hop depth cap.
   - Collect unique `(targetDb, targetCol, id)` tuples across all docs in the result batch, verify caller authorization (`documents:read` on target collection!), fetch via bounded concurrency (LRU-first via `engine.getDocument`), and attach populated sub-object cleanly alongside (or under configured populated view / Mongoose-compatible replacement) respecting optional `select` / exclude projections!
2. Support `?populate=ownerId` (or `POST /find` `populate` descriptor array with `path` & `select`) on Fastify routes.
3. Add `.populate(pathOrSpecs)` method to `@gitdb/client` `Model.findById(..., { populate })` and `QueryBuilder`.

## Test Plan
- Unit & security tests verifying ID deduplication (10 notes by 1 user -> 1 parent read, not 10), `select` projection hides `passwordHash`, unauthorized target collection fails `403`, and exceeding `maxPopulateIds` returns structured `422`.
