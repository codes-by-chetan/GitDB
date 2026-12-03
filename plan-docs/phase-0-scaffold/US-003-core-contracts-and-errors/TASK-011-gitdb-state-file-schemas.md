# TASK-011: Define `.gitdb/*` State File Schemas & Format Version Validator

- **Status:** Pending
- **User Story:** [US-003](./US-003-core-contracts-and-errors.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `TASK-009`, `TASK-010`
- **Target Files:** `packages/core/src/storage/repo-files.ts`, `packages/core/tests/repo-files.test.ts`

---

## Objective
Define typed schemas and strict version/migration validation for every `.gitdb/*` file persisted in the user's private GitHub repository.

## Detailed Implementation Steps
1. Define TypeScript types and runtime validators for:
   - `.gitdb/config.json`: `{ formatVersion: 1, idType: 'objectid', documentLayout: 'sha256-prefix-1x2' | 'sha256-prefix-2x2', collectionsRoot: string }`
   - `.gitdb/settings.json`: `{ version: 1, desiredMode: 'github-api' | 'local-git', memory: { mode: 'constrained' | 'auto' | 'capped', userCapMb?: number }, cache: { ttlMs: number, verifyHeadOnRead: boolean }, sync: { fetchIntervalMs: number }, rateLimit: { maxConcurrent: number }, limits: { maxDocumentBytes: number, maxNestingDepth: number, defaultListLimit: number, maxListLimit: number, requireIfMatch: boolean }, timeouts: { requestTimeoutMs: number, lockWaitTimeoutMs: number, shutdownGraceMs: number } }`
   - `.gitdb/auth.json`: `{ version: 1, admin: { username: string, passwordHash: string, updatedAt: string }, apiKeys: Array<{ id: string, name: string, prefix: string, hash: string, scopes: string[], collections?: string[], createdAt: string, revokedAt?: string, expiresAt?: string }> }`
   - `.gitdb/secrets.enc.json`: `{ version: 1, algorithm: 'aes-256-gcm', iv: string, tag: string, ciphertext: string, updatedAt: string }`
   - `.gitdb/schemas/<collection>.json`: serialized schema descriptor matching `@gitdb/schema`.
2. Implement `validateRepoConfig(raw)` rejecting unknown/unsupported `formatVersion` values with `ConfigurationError` and preventing unsafe `collectionsRoot` path traversal.
3. Implement guard asserting no secret-like fields (`pat`, `token`, `encryptionKey`, `password`) ever appear in `.gitdb/config.json` or `.gitdb/settings.json`.

## Test Plan
- Test valid `formatVersion: 1` configs for both `1x2` and `2x2` layouts.
- Reject unsupported `formatVersion: 2` or malformed `collectionsRoot` (`../`).
- Reject accidental secret keys in `config.json` / `settings.json`.
