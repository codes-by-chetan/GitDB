# US-004: GitHub API Storage Provider

- **Status:** Pending
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Priority:** Critical (Wave 2)
- **Blocked By:** `US-002`, `US-003`
- **Unblocks:** `US-006`, `US-013`, `US-015`
- **Parallelizable With:** `US-005`
- **Package:** `packages/provider-github` (`@gitdb/provider-github`)

---

## User Story

> **As the** GitDB engine and server,  
> **I want** a GitHub REST API `StorageProvider` implementation using the Contents and Git Trees APIs,  
> **So that** GitDB can read, create, update, delete, list documents, and manage `.gitdb/*` files directly against GitHub with strict SHA precondition guarantees.

---

## Context & Spec Traceability
- [Section 5.5 — Collection listing](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L269-L271)
- [Section 6 — Core contracts](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L273-L320)
- [Section 10 — GitHub API provider](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L457-L460)
- [Section 12 — Storage mode A: GitHub API](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L496-L503)

---

## Acceptance Criteria
1. Typed HTTP/Octokit GitHub client extracts rate-limit headers (`x-ratelimit-*`, `Retry-After`), enforces timeouts, and never leaks PATs in logs or error payloads.
2. `putDocument` honors `absent` (fails `409` if path already exists rather than overwriting) and `revision` (passes blob `sha`, maps `409`/`422` SHA mismatch to `ConflictError`), returning `{ revision, commitSha, treeSha }`.
3. `deleteDocument` passes `expectedRevision`, maps mismatch to `ConflictError`, and returns `{ commitSha, treeSha }`.
4. `listPaths` fetches the collection subtree via `GET /git/trees/:sha?recursive=1` first, falls back to bounded cursor-limited subtree traversal when `truncated === true`, and aborts safely if per-call API budget is exceeded.
5. Control-plane helpers allow reading/writing `.gitdb/*` files, listing accessible private repos, creating a private repo, and verifying token permissions (`Contents` read/write + private flag).

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-012` | Implement GitHub REST client wrapper and error mapper | Pending | `packages/provider-github/src/client.ts` | [TASK-012](./TASK-012-github-rest-client-wrapper.md) |
| `TASK-013` | Implement document CRUD and SHA preconditions | Pending | `packages/provider-github/src/provider.ts` | [TASK-013](./TASK-013-document-crud-and-preconditions.md) |
| `TASK-014` | Implement recursive Trees listing and bounded fallback | Pending | `packages/provider-github/src/list-paths.ts` | [TASK-014](./TASK-014-trees-listing-and-fallback.md) |
| `TASK-015` | Implement HEAD/health, repo management, and `.gitdb/*` I/O | Pending | `packages/provider-github/src/control-plane.ts` | [TASK-015](./TASK-015-repo-head-health-and-gitdb-io.md) |
