# TASK-061: Implement `local-git` Preflight Checks & TOCTOU Re-Check

- **Status:** Pending
- **User Story:** [US-018](./US-018-storage-preflight-and-mode-state-machine.md)
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`)
- **Blocked By:** `US-006`, `US-014`, `US-017`
- **Target Files:** `packages/core/src/sync/preflight.ts`, `packages/core/tests/preflight.test.ts`

---

## Objective
Implement deterministic preflight checks verifying Git CLI availability, repo/branch access, disk capacity/writability, and sufficient `MemoryPlanner` headroom before cloning.

## Detailed Implementation Steps
1. Check `gitCli` (`checkGitCli()`).
2. Check `repositoryAccess` & `branchState` (verify PAT, push access, branch fetchable, no unresolved conflicts).
3. Check `diskWritable` (create/remove probe file in `GITDB_DATA_DIR`) and `diskCapacity` (`fs.statfs` checking free space >= estimated repo size * safety multiplier + headroom for pack/temp clone). Detect ephemeral vs persistent warning hint where observable.
4. Check `memoryHeadroom` against `MemoryPlanner` (`effectiveCeilingMb` has sufficient non-OOM headroom for baseline + child `git` reserve).
5. Check `activeWrites` / coordinator health and expose `runPreflight()` callable both by the preflight endpoint and again inside activation step `checking` (preventing TOCTOU).
