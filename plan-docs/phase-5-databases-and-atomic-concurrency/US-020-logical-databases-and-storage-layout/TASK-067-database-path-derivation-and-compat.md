# TASK-067: Add Database Name Validation & `databases/<db>` Path Derivation

- **Status:** Done
- **User Story:** [US-020](./US-020-logical-databases-and-storage-layout.md)
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Blocked By:** `US-019`
- **Target Files:** `packages/schema/src/paths.ts`, `packages/schema/src/index.ts`, `packages/schema/tests/paths.test.ts`

---

## Objective
Support MongoDB-like multi-database path derivation (`databases/<db>/collections/<collection>/<shard>/<id>.json`) while preserving safe backward compatibility for legacy root `collections/<collection>` paths mapped to the `'default'` database.

## Detailed Implementation Steps
1. Define `DEFAULT_DATABASE_NAME = 'default'`, `DATABASE_NAME_REGEX = /^[a-z][a-z0-9_-]{0,63}$/`, and `RESERVED_DATABASE_NAMES = new Set(['admin', 'local', 'config', 'gitdb', 'health'])` in `packages/schema/src/paths.ts`.
2. Add `validateDatabaseName(name: unknown): string` throwing structured `SchemaValidationError`.
3. Add `databaseCollectionPrefix(database, collection, options?)`, `databaseDocumentPath(database, collection, id, layout, options?)`, and `parseDatabaseDocumentPath(repoPath, layout, options?)`:
   - Canonical format: `databases/<db>/collections/<col>/<shard>/<id>.json`.
   - Legacy fallback mode for `'default'` database: also recognize `collections/<col>/<shard>/<id>.json` when `legacyRootCompat` is enabled.
4. Keep traversal/URL-encoding/absolute-path rejection strict across all new helpers.

## Test Plan
- Unit tests in `packages/schema/tests/paths.test.ts`: valid/invalid database names, reserved name rejection, path traversal attempts (`..`, `%2e%2e`, slashes), `sha256-prefix-1x2` and `2x2` derivation under `databases/<db>`, and round-trip parsing including legacy `'default'` fallback.
