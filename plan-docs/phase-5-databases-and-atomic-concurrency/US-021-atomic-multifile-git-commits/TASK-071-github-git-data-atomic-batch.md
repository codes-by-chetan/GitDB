# TASK-071: Implement Atomic Git Data API `applyBatch` in `packages/provider-github`

- **Status:** Done
- **User Story:** [US-021](./US-021-atomic-multifile-git-commits.md)
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Blocked By:** `TASK-070`
- **Target Files:** `packages/provider-github/src/provider.ts`, `packages/provider-github/src/git-data-batch.ts`, `packages/provider-github/tests/provider.test.ts`

---

## Objective
Implement atomic multi-file Git commits on GitHub using the Git Data API while verifying preconditions against current blobs and honoring quota/memory constraints.

## Detailed Implementation Steps
1. Resolve branch `headCommitSha` & `baseTreeSha` (via `GET /git/ref/heads/:branch` with `cache: 'no-store'` and `GET /git/commits/:sha`); verify `expectedHeadCommitSha` if supplied.
2. Verify per-operation `WritePrecondition`s cleanly against current blobs (`absent`, `revision`, `any`) before mutating branch ref (rejecting early with `ConflictError` / `PreconditionFailedError` without creating an orphan commit!).
3. Create blobs via `POST /git/blobs` (bounded concurrency matching scheduler limits) for `'put'` operations, build tree entries (`sha: null` for deletions in `base_tree`, `mode: '100644'`, `type: 'blob'` for puts), call `POST /git/trees`, `POST /git/commits`, and advance ref via `PATCH /git/refs/heads/:branch` with `{ sha: newCommitSha, force: false }`.
4. Map non-fast-forward `PATCH /git/refs` failure (`422`) to retryable/typed `ConflictError`.
5. Keep batch size capped (configurable max files/bytes per batch) so RSS never spikes under `constrained` 512 MB memory limits.

## Test Plan
- Mock GitHub HTTP unit tests in `packages/provider-github/tests/provider.test.ts`: multi-file `put` + `delete` in single commit, precondition mismatch aborting before tree/commit creation, non-fast-forward `PATCH /git/refs` conflict mapping, and `force: false` assertion.
