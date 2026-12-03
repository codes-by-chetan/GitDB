# US-005: Concurrency Locks & Single-Repo Commit Coordinator

- **Status:** Pending
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Priority:** Critical (Wave 2)
- **Blocked By:** `US-003`
- **Unblocks:** `US-006`, `US-007`, `US-012`, `US-015`
- **Parallelizable With:** `US-004`
- **Package:** `packages/core` (`@gitdb/core`)

---

## User Story

> **As the** GitDB core engine,  
> **I want** per-document async locks, a single-repository commit coordinator, and a core CRUD engine with strict revision preconditions,  
> **So that** concurrent requests never corrupt documents, race on branch HEAD commits, or silently overwrite stale revisions.

---

## Context & Spec Traceability
- [Section 6 — Core contracts](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L273-L320)
- [Section 7 — REST API (concurrency & idempotency notes)](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L339-L341)
- [Section 11 — Concurrency and consistency](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L479-L494)

---

## Acceptance Criteria
1. Per-document async locks serialize concurrent mutations to the same `(collection, id)`, support bounded lock-wait timeouts, and always release on error/rejection.
2. Repository commit coordinator serializes all branch-mutating operations (including creates/updates/deletes across different documents AND `.gitdb/*` commits) with bounded queue length & timeouts.
3. `GitDBEngine` checks client revision preconditions (`If-Match` / `expectedRevision`) and passes provider preconditions (`absent` or `revision`), surfacing `412`/`409` on mismatch—never implicit last-write-wins.
4. `PATCH` merges safely after acquiring document lock, validates against the collection schema + reserved-field rules, and writes with the observed blob revision.
5. Unknown timeout reconciliation hook inspects provider state (`getDocument` / `getRepositoryHead`) and avoids blind duplicate retries.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-016` | Implement per-document async lock manager with timeouts | Pending | `packages/core/src/concurrency/doc-locks.ts` | [TASK-016](./TASK-016-per-document-async-locks.md) |
| `TASK-017` | Implement single-repository commit coordinator | Pending | `packages/core/src/concurrency/repo-coordinator.ts` | [TASK-017](./TASK-017-repo-commit-coordinator.md) |
| `TASK-018` | Implement core CRUD engine and crash/timeout reconciliation | Pending | `packages/core/src/engine.ts`, `packages/core/src/documents/*.ts` | [TASK-018](./TASK-018-core-crud-engine-and-reconciliation.md) |
