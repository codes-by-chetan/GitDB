# TASK-100: Implement Mongoose `Model` Methods & Chainable `QueryBuilder`

- **Status:** Pending
- **User Story:** [US-030](./US-030-mongoose-client-sdk-parity.md)
- **Phase:** Phase 9 — MongoDB Query, Update & Client SDK Parity
- **Blocked By:** `US-024`, `US-028`, `US-029`
- **Target Files:** `packages/client/src/query-builder.ts`, `packages/client/src/model.ts`, `packages/client/src/index.ts`

---

## Objective
Provide ergonomic Mongoose-compatible static model methods and chainable queries in `@gitdb/client` with strict TypeScript types.

## Detailed Implementation Steps
1. Create typed `QueryBuilder<TResult, TDoc>` implementing `PromiseLike<TResult>` (`then`, `catch`, `finally`, `exec()`):
   - Support `.select(fields)`, `.sort(spec)`, `.limit(n)`, `.skip(n)`, `.populate(pathOrSpec)`, `.bypassCache(flag)`, `.signal(abortSignal)`, `.cursor(cursor)`.
2. Implement full `Model<TDoc>` method suite delegating cleanly to `/api/v1/databases/:db/collections/:collection/...`:
   - `find`, `findOne`, `findById`, `exists`, `countDocuments`, `insertMany`, `updateOne`, `updateMany`, `findOneAndUpdate`, `findByIdAndUpdate`, `replaceOne`, `deleteOne`, `deleteMany`, `findByIdAndDelete`.
   - Maintain backward compatibility for existing `updateById` / `replaceById` / `deleteById` / `list` methods!
3. Run registered `Schema` `pre` / `post` hooks cleanly around each operation.

## Test Plan
- Client unit tests with mocked HTTP transport verifying generated request payloads/URLs for chained `.find(...).select().sort().limit().populate()`, `.exec()` vs direct `await`, and `pre`/`post` hook execution.
