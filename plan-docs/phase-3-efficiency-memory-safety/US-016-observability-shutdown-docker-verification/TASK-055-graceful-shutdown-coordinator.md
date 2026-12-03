# TASK-055: Implement SIGTERM/SIGINT Graceful Shutdown Coordinator

- **Status:** Pending
- **User Story:** [US-016](./US-016-observability-shutdown-docker-verification.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-054`
- **Target Files:** `apps/server/src/lifecycle/shutdown.ts`, `apps/server/src/main.ts`, `tests/integration/shutdown.test.ts`

---

## Objective
Implement deterministic once-only SIGTERM/SIGINT draining across both `launcher.ts` and `main.ts` so active requests finish safely within termination deadlines.

## Detailed Implementation Steps
1. Register idempotent `once` signal guard (`draining` flag) on `SIGTERM` and `SIGINT` — ignore duplicate signals while drain is already in progress.
2. Execute ordered shutdown sequence:
   1. Set `draining = true`; `/health/ready` immediately returns `503`.
   2. Stop accepting new `/api/v1` write mutations (`503`) and stop periodic HEAD-check / watchdog intervals.
   3. Wait up to bounded `shutdownDeadlineMs` (e.g. default 45s, safely inside Docker's 60s `stop_grace_period`) for `RepoCommitCoordinator` and active HTTP requests to complete or fail cleanly.
   4. Run optional `onBeforeClose` hook (reserved for Phase 4 `local-git` final commit/push).
   5. Close Fastify HTTP server, flush logger streams, exit `0` if clean or non-zero (`1`) if drain deadline expired / sync incomplete!
3. **Never** call premature `process.exit()` before async drain promises settle.
4. Integration test SIGTERM during an active slow write, during simulated GitHub throttling, and with multiple rapid SIGTERM signals.
