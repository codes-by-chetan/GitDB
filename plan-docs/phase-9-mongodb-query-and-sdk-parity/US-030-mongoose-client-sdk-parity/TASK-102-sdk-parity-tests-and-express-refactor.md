# TASK-102: Write Client SDK Parity Tests & Refactor Express Example

- **Status:** Pending
- **User Story:** [US-030](./US-030-mongoose-client-sdk-parity.md)
- **Phase:** Phase 9 — MongoDB Query, Update & Client SDK Parity
- **Blocked By:** `TASK-101`
- **Target Files:** `packages/client/tests/mongoose-parity.test.ts`, `examples/express/src/`, `tests/integration/example-express.test.ts`

---

## Objective
Validate end-to-end Mongoose parity over live HTTP and showcase idiomatic `findOne`, `populate`, `.sort()`, update operators, and `pre('save')` hooks inside `examples/express`.

## Detailed Implementation Steps
1. Add live HTTP test suite (`packages/client/tests/mongoose-parity.test.ts`) exercising chained `.find()`, `$in`/`$gt`/`$or`, `$inc`/`$push`, `.populate()`, `countDocuments`, `exists`, and `DocumentInstance.save()`.
2. Update `examples/express` models and services to leverage `User.findOne({ email })`, `Note.find({ ownerId }).sort({ createdAt: -1 }).populate('ownerId', { select: ['name', 'email'] })`, and `$set`/`$inc` cleanly, verifying the Express browser workbench & all integration tests pass!

## Test Plan
- Run `pnpm test`, `pnpm run lint`, `pnpm run build`, and Express integration tests cleanly (`0` failures).
