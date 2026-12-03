# US-019: Local-Git CRUD Provider, Sync Coordinator & Shutdown Drain

- **Status:** Pending
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`, v1.x)
- **Priority:** Medium (Wave 7 — Milestone 4 Gate)
- **Blocked By:** `US-016`, `US-017`, `US-018`
- **Unblocks:** None (Phase 4 Completion)
- **Parallelizable With:** None
- **Packages / Apps:** `packages/provider-local-git`, `packages/core/src/sync/`, `apps/server`, `apps/admin`

---

## User Story

> **As a** GitDB operator using Local Git Clone mode (`local-git`),  
> **I want** fast local filesystem/Git-object reads, remote-confirmed local commits + safe pushes, explicit fetch/reconciliation sync, and SIGTERM final push draining,  
> **So that** read latency and GitHub read-quota consumption drop dramatically without risking force-pushes, silent divergence, or lost writes on shutdown.

---

## Context & Spec Traceability
- [Section 11 — Concurrency (`local-git` never `--force`)](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L489)
- [Section 13.3–13.4 — Local Git Clone read/write flow & Synchronization](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L529-L545)
- [Section 14 — Graceful shutdown (`local-git` final push)](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L559-L564)
- [Section 19 — Observability (`local-git` metrics)](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L703)

---

## Acceptance Criteria
1. `LocalGitStorageProvider` serves `getDocument` and `listPaths` locally (no per-file GitHub API requests), extracts accurate Git blob SHAs (`git hash-object` / `git ls-tree`), and performs remote-confirmed writes (`lock -> write JSON -> git add & commit -> safe git push -> confirm remote HEAD -> respond success`).
2. Failed/uncertain push NEVER returns API success; unpushed local commit is preserved safely and subsequent conflicting operations block/reconcile rather than diverging or force-pushing (`--force` strictly forbidden).
3. Periodic & manual sync (`POST /admin/sync/fetch`, `POST /admin/sync/push`, `GET /admin/sync/status`) use `git fetch` + explicit reconciliation (never blind `git pull` auto-merge), surface non-fast-forward conflicts, and recheck free disk + memory headroom periodically.
4. Graceful SIGTERM drain finishes in-flight local commits, attempts final push/reconciliation within bounded deadline, and reports non-zero/incomplete status if required sync didn't complete.
5. All Phase 4 integration, conflict/non-fast-forward, SIGTERM-during-push, and E2E tests pass.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-064` | Implement `LocalGitStorageProvider` CRUD and remote-confirmed push | Pending | `packages/provider-local-git/src/provider.ts` | [TASK-064](./TASK-064-local-git-storage-provider.md) |
| `TASK-065` | Implement periodic/manual Sync Coordinator and conflict reconciliation | Pending | `packages/core/src/sync/sync-coordinator.ts` | [TASK-065](./TASK-065-sync-coordinator-and-reconciliation.md) |
| `TASK-066` | Wire SIGTERM final push, Sync Manager API/UI, and Phase 4 E2E tests | Pending | `apps/server/src/routes/admin-sync.ts`, `apps/admin/src/pages/SyncPage.tsx`, `tests/` | [TASK-066](./TASK-066-sigterm-final-push-sync-ui-and-e2e-tests.md) |
