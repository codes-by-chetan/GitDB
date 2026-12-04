# TASK-088: Migrate `examples/express` Auth to DB-Level Unique `email` + `O(1)` Lookup

- **Status:** Pending
- **User Story:** [US-026](./US-026-secondary-indexes-and-lookups.md)
- **Phase:** Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
- **Blocked By:** `TASK-087`
- **Target Files:** `examples/express/src/models/user.model.ts`, `examples/express/src/config/gitdb.config.ts`, `examples/express/src/services/auth.service.ts`, `tests/integration/example-express.test.ts`

---

## Objective
Demonstrate true database-enforced unique constraints and `O(1)` indexed lookups inside `examples/express` in place of client-side email scan workarounds.

## Detailed Implementation Steps
1. Update `userSchema` with `email: { type: String, required: true, trim: true, lowercase: true, format: 'email', unique: true, caseInsensitive: true }` and sync schemas cleanly (`db.syncSchemas()`).
2. Refactor `AuthService.register()` to rely on GitDB atomic `409 UNIQUE_CONSTRAINT_VIOLATION` enforcement cleanly (removing manual full-collection `findUserByEmail` loops and temporary `knownEmailToId` workarounds!).
3. Refactor `AuthService.login()` to call `UserModel.findByUnique({ email })`.

## Test Plan
- Update & run `tests/integration/example-express.test.ts` verifying DB-level `409` rejection even across two separate Express `AuthService` instances sharing the same GitDB server!
