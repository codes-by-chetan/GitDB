# TASK-029: Implement `GitDB`, `Model` CRUD & Collision-Free Revision Metadata

- **Status:** Pending
- **User Story:** [US-008](./US-008-client-sdk-odm.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `TASK-027`, `TASK-028`, `US-002`
- **Target Files:** `packages/client/src/gitdb.ts`, `packages/client/src/model.ts`, `packages/client/src/index.ts`

---

## Objective
Provide ergonomic Mongoose-inspired `GitDB` and `Model<T>` classes while avoiding collisions between SDK revision metadata and user document properties.

## Detailed Implementation Steps
1. Re-export `Schema` from `@gitdb/schema`.
2. **Collision-free revision shape decision:**
   - Return `{ data: TDocument, revision: string, commitSha?: string }` OR attach a Symbol/helper `getRevision(doc)` alongside an explicit envelope `{ doc, revision }` (recommended explicit envelope `DocumentRecord<T> = { document: T & SystemFields; revision: string; commitSha?: string }` PLUS optional convenience `findById` returning `DocumentRecord<T> | null` so a user document having a `"revision": 3` field never collides with Git blob SHA!). Document this choice clearly in SDK docs and Section 24 tracking.
3. Implement `Model<T>` methods:
   - `create(input, opts?)`: optional local schema pre-validation (`validateBeforeSend: true` default) -> `POST /api/v1/collections/:c/documents`.
   - `findById(id, opts?)`: validates ObjectId format locally first -> `GET` -> returns `null` on `404`.
   - `updateById(id, patch, { revision, ...opts })` & `replaceById(id, doc, { revision, ...opts })`: require `revision` by default and send `If-Match: revision` -> `PATCH` / `PUT`.
   - `deleteById(id, { revision, ...opts })`: require `revision` by default and send `If-Match: revision` -> `DELETE`.
   - `list({ limit, cursor, includeValues, signal })`: bounded path listing returning `{ items: Array<{ _id, path, revision? }>, nextCursor, limit }`.
4. Add runtime/JSDoc notice warning against exposing privileged `GITDB_API_KEY` in browser bundles.

## Verification
- Type-check generic inference `InferSchemaType<typeof userSchema>` across `create`, `findById`, `updateById`.
