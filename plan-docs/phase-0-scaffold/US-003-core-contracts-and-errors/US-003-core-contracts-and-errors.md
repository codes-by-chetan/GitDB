# US-003: Core Domain Errors & StorageProvider Contract

- **Status:** Pending
- **Phase:** Phase 0 — Scaffold
- **Priority:** Critical (Wave 1 Foundation)
- **Blocked By:** `US-001`
- **Unblocks:** `US-004`, `US-005`, `US-006`, `US-008`, `US-017`
- **Parallelizable With:** `US-002`
- **Package:** `packages/core` (`@gitdb/core`)

---

## User Story

> **As an** engine, storage-provider, or server developer,  
> **I want** framework-independent `StorageProvider` interfaces, typed domain errors, and `.gitdb/*` file contracts defined upfront,  
> **So that** `provider-github`, `provider-local-git`, `core`, and `server` can be built concurrently without breaking contracts or leaking sensitive internal details.

---

## Context & Spec Traceability
- [Section 5.4 — Repository config and state persistence](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L242-L268)
- [Section 6 — Core contracts](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L273-L321)
- [Section 20 — Error and failure handling](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L708-L726)

---

## Acceptance Criteria
1. Typed domain error classes exist for every failure mode (`ValidationError`, `NotFoundError`, `ConflictError`, `PreconditionFailedError`, `UnauthorizedError`, `ForbiddenError`, `RateLimitError`, `ServiceUnavailableError`, `ProviderError`, `PreflightFailedError`, `MemoryPressureError`, `ConfigurationError`).
2. `toPublicError()` maps domain errors to safe HTTP status codes and public JSON bodies while stripping raw PATs, encryption keys, and unfiltered GitHub payloads.
3. `StorageProvider` includes `getDocument`, `putDocument`, `deleteDocument` (returning `{ commitSha?: string; treeSha?: string }`), `listPaths`, `getRepositoryHead`, and `health`, plus `.gitdb/*` config/settings/auth/secrets contracts.
4. Format-version migration/validation rejects unsupported `.gitdb/config.json` versions cleanly.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-009` | Define typed domain errors and public sanitization mapper | Pending | `packages/core/src/errors/*.ts` | [TASK-009](./TASK-009-domain-errors-and-sanitization.md) |
| `TASK-010` | Define StorageProvider, CommitResult, and provider contracts | Pending | `packages/core/src/storage/provider.ts` | [TASK-010](./TASK-010-storage-provider-contracts.md) |
| `TASK-011` | Define `.gitdb/*` state schemas and version validator | Pending | `packages/core/src/storage/repo-files.ts` | [TASK-011](./TASK-011-gitdb-state-file-schemas.md) |
