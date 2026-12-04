# US-021: Atomic Multi-File Git Commits (`github-api` & `local-git`)

- **Status:** Done
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Priority:** Critical (Wave 8 — Track B)
- **Blocked By:** `US-019`
- **Unblocks:** `US-022`, `US-025`, `US-027`
- **Parallelizable With:** `US-020`, `US-032`
- **Packages / Apps:** `packages/core`, `packages/provider-github`, `packages/provider-local-git`

---

## User Story

> **As a** GitDB engine enforcing cross-document invariants,  
> **I want** both `github-api` and `local-git` storage providers to commit multiple document, unique-index, and relation changes inside a **single atomic Git commit**,  
> **So that** partial writes, split-brain index corruption, and half-applied cascades can never occur even if an error or rate limit hits mid-operation.

---

## Context & Design Notes
- In `github-api` mode, single-file `PUT /contents` cannot span multiple files atomically. Using GitHub's Git Data API (`GET /git/ref`, `GET /git/commits`, `POST /git/blobs`, `POST /git/trees` with `base_tree`, `POST /git/commits`, `PATCH /git/refs/heads/:branch` with `force: false`) creates one commit atomically and rejects non-fast-forward concurrent updates (`409` / `422` without `--force`).
- In `local-git` mode, staging multiple file writes/`git rm` changes in a single commit before remote-confirmed `git push` gives equivalent atomicity with clean working-tree rollback on pre-push failure.

---

## Acceptance Criteria
1. `StorageProvider` defines `applyBatch(operations, options)` validating per-path `WritePrecondition`s (`absent`, `revision`, `any`) before advancing branch HEAD.
2. `GitHubStorageProvider.applyBatch` commits 1..N file creations/updates/deletions in a single commit via Git Data API, returning `{ commitSha, treeSha, revisionsByPath }` and obeying quota & memory bounds.
3. `LocalGitStorageProvider.applyBatch` commits all staged batch operations in one Git commit and confirms remote push without `--force`, cleanly rolling back staged/uncommitted changes if precondition checks or staging fail.
4. Both providers reject partial/conflicting batches atomically (`ConflictError` / `PreconditionFailedError`) with zero side effects on HEAD.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-070` | Extend `StorageProvider` contract with `CommitBatchOperation` & `applyBatch` | Done | `packages/core/src/storage/provider.ts`, `packages/core/src/errors/` | [TASK-070](./TASK-070-storage-provider-batch-contract.md) |
| `TASK-071` | Implement atomic Git Data API `applyBatch` in `packages/provider-github` | Done | `packages/provider-github/src/provider.ts`, `packages/provider-github/tests/` | [TASK-071](./TASK-071-github-git-data-atomic-batch.md) |
| `TASK-072` | Implement atomic multi-file commit + rollback `applyBatch` in `packages/provider-local-git` | Done | `packages/provider-local-git/src/provider.ts`, `packages/provider-local-git/tests/` | [TASK-072](./TASK-072-local-git-atomic-batch.md) |
