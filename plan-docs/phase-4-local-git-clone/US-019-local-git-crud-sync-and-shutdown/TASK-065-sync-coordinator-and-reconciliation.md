# TASK-065: Implement Periodic & Manual Sync Coordinator with Explicit Reconciliation

- **Status:** Pending
- **User Story:** [US-019](./US-019-local-git-crud-sync-and-shutdown.md)
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`)
- **Blocked By:** `TASK-064`
- **Target Files:** `packages/core/src/sync/sync-coordinator.ts`, `packages/core/tests/sync-coordinator.test.ts`

---

## Objective
Coordinate background and manual `git fetch` / `git push` operations safely without overlapping pushes, blind `git pull` merges, or unmonitored disk/memory exhaustion.

## Detailed Implementation Steps
1. Serialize all sync operations (`fetch`, `push`, shutdown push) under one `SyncCoordinator` mutex coordinated with `RepoCommitCoordinator` so periodic pushes never race shutdown pushes or active writes.
2. Track & persist sync status fields: `lastSuccessfulFetchAt`, `lastSuccessfulPushAt`, `remoteHeadSha`, `localHeadSha`, `pendingCommits`, `syncState` (`idle | fetching | pushing | conflicted | degraded`), `lastError`, and `diskFreeBytes`.
3. **Fetch & Reconcile (`fetchAndReconcile()`):**
   - Run `git fetch origin <branch>`.
   - Inspect relationship between `localHeadSha` and `origin/<branch>`:
     - Fast-forward possible (`local` is ancestor of `remote`): fast-forward cleanly (`git merge --ff-only`) and invalidate changed paths in `DocumentLRU` via hierarchical diff!
     - Diverged (both local unpushed commits and new remote commits exist): **stop, mark `syncState = 'conflicted'`, never auto-merge blindly or `--force` push, and surface actionable conflict details**.
4. Periodically recheck `diskCapacity` (`fs.statfs`) and `MemoryPlanner` headroom; degrade `local-git` safely to read-only or pause sync if disk runs critically low.
