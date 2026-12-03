# TASK-064: Implement `LocalGitStorageProvider` CRUD & Remote-Confirmed Writes

- **Status:** Pending
- **User Story:** [US-019](./US-019-local-git-crud-sync-and-shutdown.md)
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`)
- **Blocked By:** `US-017`, `US-018`
- **Target Files:** `packages/provider-local-git/src/provider.ts`, `packages/provider-local-git/tests/provider.test.ts`

---

## Objective
Implement `StorageProvider` over the validated local Git working clone with fast local reads and strict remote-confirmed v1 writes.

## Detailed Implementation Steps
1. **`getDocument(path)`:**
   - Verify path confinement inside clone root -> read JSON file -> compute/read Git blob SHA (`git hash-object` or index/tree lookup) and `HEAD` `observedCommitSha` -> return `StoredDocument | null`.
2. **`listPaths(prefix, cursor, limit)`:**
   - Enumerate local tree via `git ls-tree -r --name-only HEAD -- <prefix>` or safe bounded filesystem walk, filtering valid ObjectId `.json` files and returning deterministic cursor pages.
3. **`putDocument(path, value, precondition)` & `deleteDocument(path, expectedRevision)`:**
   - Verify precondition against current local file/blob SHA (`absent` -> file must not exist; `revision` -> current blob SHA must match `expectedRevision`, else `ConflictError`).
   - Write file atomically (write temp + rename inside collection bucket) or `git rm` -> `git add` -> `git commit` -> run `git push origin HEAD:<branch>` (NEVER `--force`) -> verify remote ref updated -> return `{ revision, commitSha, treeSha }`.
   - If push fails (e.g. non-fast-forward or network failure): **do not return success**; leave repository sync state flagged (`pendingCommits > 0` or `conflicted`), prevent uncontrolled divergence on subsequent writes until reconciled, and return `ConflictError` / `ServiceUnavailableError`.
4. Support `.gitdb/*` control-plane file writes in `local-git` mode through the exact same commit + remote-confirmed push pipeline.
