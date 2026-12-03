# TASK-007: Implement Payload Security Guards & Reserved Field Rules

- **Status:** Pending
- **User Story:** [US-002](./US-002-shared-schema-and-validation.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `US-001`
- **Target Files:** `packages/schema/src/guards.ts`, `packages/schema/tests/guards.test.ts`

---

## Objective
Protect GitDB against prototype pollution, JSON bombs, overly deep nesting, non-JSON types, and user tampering with engine-managed document fields.

## Detailed Implementation Steps
1. Define `RESERVED_DOCUMENT_FIELDS = ['_id', 'createdAt', 'updatedAt'] as const`.
2. Implement `UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])` recursive traversal guard:
   - Inspect `Object.getOwnPropertyNames(obj)` (and parsed JSON structures) across nested objects and arrays.
   - Reject objects containing unsafe keys or exceeding `maxDepth` (configurable, e.g. default `32`).
   - Clone sanitized objects using `Object.create(null)` or clean plain object reconstruction without inheriting unsafe keys.
3. Implement `assertDocumentSizeWithinLimit(value: unknown, maxBytes: number)` measuring UTF-8 serialized byte length (`Buffer.byteLength` / `TextEncoder`).
4. Implement `stripOrRejectEngineManagedFields(payload, mode: 'create' | 'patch' | 'put')`:
   - Reject user-supplied `createdAt` or `updatedAt` mutations (or document exact strict policy: reject caller overrides of reserved fields on create/update).
   - Ensure `_id` cannot be overwritten on `PATCH`/`PUT`.

## Test Plan
- Test `JSON.parse('{"__proto__":{"polluted":true}}')` is caught and never pollutes `Object.prototype`.
- Test nested `constructor.prototype` attacks inside arrays.
- Test depth > `maxDepth` and payload > `maxBytes` fail with clear validation errors.
