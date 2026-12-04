# TASK-070: Extend `StorageProvider` Contract with `CommitBatchOperation` & `applyBatch`

- **Status:** Done
- **User Story:** [US-021](./US-021-atomic-multifile-git-commits.md)
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Blocked By:** `US-019`
- **Target Files:** `packages/core/src/storage/provider.ts`, `packages/core/src/index.ts`

---

## Objective
Define provider-agnostic types and preconditions for atomic multi-file Git commits across both storage engines.

## Detailed Implementation Steps
1. Add `BatchPutOperation` (`kind: 'put'`, `path`, `content: string` or serialized JSON object, `precondition: WritePrecondition`) and `BatchDeleteOperation` (`kind: 'delete'`, `path`, `expectedRevision?: string`, `allowMissing?: boolean`) in `packages/core/src/storage/provider.ts`.
2. Define `BatchCommitResult` (`commitSha`, `treeSha`, `revisions: Record<string, string>`, `deletedPaths: string[]`).
3. Add `expectedHeadCommitSha?: string` & `commitMessage: string` & `signal?: AbortSignal` options to `applyBatch(operations, options)`.
4. Enforce path safety validation (no traversal, normalized relative paths, unique paths within a single batch) in a shared core validation helper before passing operations to providers.

## Test Plan
- Core unit tests verifying duplicate-path rejection within a batch, unsafe path rejection, and contract type checks.
