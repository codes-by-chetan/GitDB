# TASK-101: Add `DocumentInstance` Wrapper (`new Model()`, `.save()`)

- **Status:** Pending
- **User Story:** [US-030](./US-030-mongoose-client-sdk-parity.md)
- **Phase:** Phase 9 — MongoDB Query, Update & Client SDK Parity
- **Blocked By:** `TASK-100`
- **Target Files:** `packages/client/src/document-instance.ts`, `packages/client/src/model.ts`

---

## Objective
Enable `const user = User.new(data)` / `new User(data)` document instances with dirty-field tracking, `.validate()`, `.save()`, `.deleteOne()`, and `.toJSON()` just like Mongoose documents while retaining optimistic Git `revision` safety.

## Detailed Implementation Steps
1. Implement `Model` factory/constructor helper (`Model.hydrate(record)` and `Model.createInstance(data)` / callable constructor pattern if cleanly type-safe in ESM TS) producing `GitDBDocument<TDoc>`.
2. Track `isNew`, `revision` (`ETag`), `path`, and modified fields so calling `.save()`:
   - Runs `pre('validate')` -> Schema validation -> `pre('save')` -> `POST` (if `isNew`) or `PATCH` with `If-Match: revision` (if existing) -> refreshes `revision` & `updatedAt` -> runs `post('save')`.
3. Provide `.toJSON()` returning clean POJO fields and `.deleteOne()` issuing `DELETE` with current `revision`.

## Test Plan
- Unit + integration tests: construct new doc -> `.save()` creates with revision -> mutate property -> `.save()` patches cleanly with automatic `If-Match` -> concurrent external edit triggers `GitDBPreconditionError` (`412`) -> `.deleteOne()` removes doc.
