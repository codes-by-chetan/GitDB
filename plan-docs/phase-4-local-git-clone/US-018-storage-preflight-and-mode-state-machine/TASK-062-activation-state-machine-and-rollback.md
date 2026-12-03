# TASK-062: Implement Activation/Deactivation State Machine & Rollback

- **Status:** Pending
- **User Story:** [US-018](./US-018-storage-preflight-and-mode-state-machine.md)
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`)
- **Blocked By:** `TASK-061`
- **Target Files:** `packages/core/src/sync/mode-state-machine.ts`, `packages/core/tests/mode-state-machine.test.ts`

---

## Objective
Execute safe asynchronous transitions between `github-api` and `local-git` without dropping writes or leaving broken temporary clones behind.

## Detailed Implementation Steps
1. Implement job tracker storing bounded job status `{ jobId, state, progress, error?, startedAt, finishedAt? }`; forbid overlapping activation/deactivation jobs (`409`).
2. Activation sequence:
   - `checking` (re-run preflight) -> `cloning` (clone into isolated temp directory under `GITDB_DATA_DIR`) -> `validating` (check origin, branch, `.gitdb/config.json`) -> `draining-writes` (pause new writes briefly via coordinator) -> `reconciling-HEAD` (`git fetch` if remote moved during clone) -> `activating` (atomic rename/move to active clone path + swap active `StorageProvider` reference + recompute `MemoryPlanner` git reserve) -> `local-git-ready`.
3. On failure in any step: preserve `github-api` provider as active, unpause coordinator, clean temporary clone directory safely, and transition state cleanly back to `api-ready`.
4. Implement `deactivate()` draining writes, confirming zero unpushed critical state (or warning/pushing first), swapping active provider back to `github-api`, and optionally cleaning clone workspace.
