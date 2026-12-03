# TASK-006: Implement Deterministic Path Derivation & Collection Allowlist

- **Status:** Pending
- **User Story:** [US-002](./US-002-shared-schema-and-validation.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `TASK-005`
- **Target Files:** `packages/schema/src/paths.ts`, `packages/schema/tests/paths.test.ts`

---

## Objective
Implement deterministic SHA-256 document path derivation and strict collection-name allowlist validation preventing directory traversal and hot directories.

## Detailed Implementation Steps
1. Implement `COLLECTION_NAME_REGEX = /^[a-z][a-z0-9_-]{0,63}$/` plus reserved name checks (e.g., disallow `.git`, `.gitdb`, `..`, `.`).
2. Implement `validateCollectionName(name: unknown): string`.
3. Define `DocumentLayout = 'sha256-prefix-1x2' | 'sha256-prefix-2x2'`.
4. Implement `documentPath(collection, id, layout = 'sha256-prefix-1x2', collectionsRoot = 'collections')`:
   - Validate `collection` and `id` first.
   - Hash `id` via SHA-256 hex digest (`node:crypto` or Web Crypto in browser-compatible builds; keep pure or isomorphic!). Note: since `@gitdb/schema` may be imported by `@gitdb/client` or `apps/admin`, separate server-only `node:crypto` path helper or use isomorphic SHA-256 helper if needed client-side.
   - Return `collections/${collection}/${hash.slice(0, 2)}/${id}.json` for `1x2`, and `.../${hash.slice(0, 2)}/${hash.slice(2, 4)}/${id}.json` for `2x2`.
5. Implement `collectionPrefix(collection, collectionsRoot = 'collections')` and `parseDocumentPath(path, layout)` to extract `{ collection, id }` safely.

## Test Plan
- Verify deterministic paths for known sample IDs in both `1x2` and `2x2` layouts.
- Verify traversal payloads (`../etc/passwd`, `users/../../.gitdb`, `%2e%2e`, backslashes) throw validation errors.
- Verify uniform distribution sanity across 1,000 sequential ObjectIds (confirming leading timestamp does not cluster into a single bucket).
