# US-018: Storage Mode Preflight & Activation State Machine

- **Status:** Pending
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`, v1.x)
- **Priority:** Medium (Wave 7)
- **Blocked By:** `US-006`, `US-014`, `US-017`
- **Unblocks:** `US-019`
- **Parallelizable With:** None (sequential inside Wave 7)
- **Packages / Apps:** `packages/core/src/sync/`, `apps/server`, `apps/admin`

---

## User Story

> **As a** GitDB administrator,  
> **I want** machine-readable preflight verification and an asynchronous, rollback-safe state machine to activate or deactivate `local-git` mode,  
> **So that** switching from `github-api` to `local-git` never disrupts active writes, leaks temporary clones, or enables local cloning on hosts lacking disk or RAM headroom.

---

## Context & Spec Traceability
- [Section 3 — Single active mode (`desiredMode` vs `activeMode`)](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L92)
- [Section 13.1–13.2 — Prerequisites & Activation state machine](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L509-L528)
- [Section 15.2–15.3 — Admin storage endpoints & preflight contract](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L583-L627)

---

## Acceptance Criteria
1. `POST /admin/storage/local-git/preflight` executes all checks (`gitCli`, `repositoryAccess`, `diskWritable`, `diskCapacity`, `memoryHeadroom`, `branchState`, `activeWrites`) and returns Section 15.3 JSON.
2. Activation runs asynchronously (`POST /admin/storage/local-git/activate` returns `jobId` polled via `GET /admin/storage/jobs/:jobId`), rechecking critical prerequisites at activation time (TOCTOU protection).
3. State machine executes `api-ready -> checking -> cloning -> validating -> draining-writes -> reconciling-HEAD -> activating -> local-git-ready`, rolling back cleanly to `api-ready` and removing temporary directories on any failure.
4. `desiredMode` and `activeMode` are stored separately; ephemeral disk warnings are surfaced clearly when persistent disk isn't detected.
5. Deactivation drains writes and switches back safely to `github-api`.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-061` | Implement preflight engine with disk and memory headroom checks | Pending | `packages/core/src/sync/preflight.ts` | [TASK-061](./TASK-061-local-git-preflight-checks.md) |
| `TASK-062` | Implement async activation/deactivation state machine and rollback | Pending | `packages/core/src/sync/mode-state-machine.ts` | [TASK-062](./TASK-062-activation-state-machine-and-rollback.md) |
| `TASK-063` | Persist desired/active mode and wire Admin Storage Engine API & UI | Pending | `apps/server/src/routes/admin-storage.ts`, `apps/admin/src/pages/StoragePage.tsx` | [TASK-063](./TASK-063-mode-persistence-admin-api-and-ui.md) |
