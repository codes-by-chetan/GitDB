# TASK-005: Implement ObjectId Generation & Validation

- **Status:** Pending
- **User Story:** [US-002](./US-002-shared-schema-and-validation.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `US-001`
- **Target Files:** `packages/schema/src/object-id.ts`, `packages/schema/tests/object-id.test.ts`

---

## Objective
Provide server-safe BSON ObjectId generation and strict validation helpers with zero MongoDB server dependency.

## Detailed Implementation Steps
1. Add `bson` dependency to `packages/schema`.
2. Implement `generateObjectId(): string` returning `new ObjectId().toHexString()` (24 lowercase hex characters).
3. Implement `isValidObjectId(value: unknown): value is string` matching `/^[0-9a-f]{24}$/` (strictly lowercase; reject uppercase/whitespace/path chars).
4. Implement `assertValidObjectId(value: unknown): string` throwing a typed validation error on invalid input.
5. Implement `assertImmutableId(existingId: string, incomingPayload: Record<string, unknown>): void` rejecting attempts to alter `_id` on `PATCH`/`PUT`.

## Test Plan
- Verify generated IDs match `/^[0-9a-f]{24}$/` and are unique across rapid bursts.
- Reject uppercase hex, 23/25-char strings, null bytes, slashes, `../`, and non-strings.
- Reject `_id` mutation attempts while allowing matching `_id` or omitted `_id` per route semantics.
