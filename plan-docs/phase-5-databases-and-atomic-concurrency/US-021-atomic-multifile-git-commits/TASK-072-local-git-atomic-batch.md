# TASK-072: Implement Atomic Multi-File `applyBatch` in `packages/provider-local-git`

- **Status:** Done
- **User Story:** [US-021](./US-021-atomic-multifile-git-commits.md)
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Blocked By:** `TASK-070`
- **Target Files:** `packages/provider-local-git/src/provider.ts`, `packages/provider-local-git/tests/provider.test.ts`

---

## Objective
Implement atomic multi-file commits with remote-confirmed push and clean rollback on the `local-git` storage provider.

## Detailed Implementation Steps
1. Acquire staging exclusion under `RepoCommitCoordinator` -> verify clean index/working tree or fail fast -> check all operation preconditions (`absent` / `revision` blob SHA via `git ls-tree` or `git hash-object`) before modifying any files.
2. Snapshot/backup touched paths (or rely on clean HEAD `git checkout --` / `git clean` strictly scoped to batch paths after verifying preconditions) -> write `'put'` files atomically and `git rm` deleted paths -> run single `git commit -m ...` -> run remote-confirmed `git push origin HEAD:<branch>` (NEVER `--force`).
3. If precondition verification or file write fails before `git commit`, restore modified batch paths and unstage cleanly so working tree remains pristine. If `git push` fails, preserve local commit + flag sync conflict state identically to single-doc writes.
4. Compute exact post-commit blob SHAs (`revisions`) and return `BatchCommitResult`.

## Test Plan
- Bare-remote Git integration tests verifying multi-file batch commits create 1 Git commit with exact blob SHAs, failed precondition rolls back working tree with zero leftover dirty files, and diverged remote blocks push safely without `--force`.
