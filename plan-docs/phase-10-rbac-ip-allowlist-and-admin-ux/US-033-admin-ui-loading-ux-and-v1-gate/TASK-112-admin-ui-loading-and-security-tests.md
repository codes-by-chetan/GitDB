# TASK-112: Write Admin UI Loading, Stale-Data & Security Management Tests

- **Status:** Pending
- **User Story:** [US-033](./US-033-admin-ui-loading-ux-and-v1-gate.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `TASK-109`, `TASK-110`, `TASK-111`
- **Target Files:** `apps/admin/tests/`, `tests/integration/admin-ux.test.ts`

---

## Objective
Verify programmatically that Admin UI pages clear stale state immediately on transitions, show loading indicators properly, cancel/ignore out-of-order responses, and manage Databases/Users/IPs reliably.

## Detailed Implementation Steps
1. Set up clean UI component & state-transition test harness (`apps/admin/tests/`) using mocked delayed `fetch` promises:
   - Assert switching collection clears previous rows synchronously before promise resolves.
   - Assert spinner/skeleton nodes are visible while pending and disappear on completion/error.
   - Assert out-of-order slow request from previous selection never clobbers newer collection results.
2. Add API integration tests covering Admin UI endpoints (`/admin/databases`, `/admin/security/users`, `/admin/security/roles`, `/admin/security/network`).

## Test Plan
- All Admin UI unit/integration tests pass under `pnpm test` (`0` failures).
