# TASK-052: Implement Priority Queues, Anti-Starvation & Jittered Backoff

- **Status:** Pending
- **User Story:** [US-015](./US-015-github-quota-scheduler.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-051`
- **Target Files:** `packages/core/src/scheduler/operation-scheduler.ts`

---

## Objective
Schedule GitHub API calls across priority lanes (`interactive-write`, `interactive-read`, `background`) with bounded concurrency, anti-starvation aging, and safe retry backoff.

## Detailed Implementation Steps
1. Maintain priority lanes with bounded concurrency (`maxConcurrentRequests`, configurable & scaled safely by `MemoryPlanner`) and max queue depth.
2. Implement weighted/aged dispatch (e.g. promote a background item after N interactive dispatches or max wait age so background tasks never starve permanently).
3. Implement exponential backoff with full jitter on `429` / secondary `403` / transient `5xx` **only for safe/idempotent reads**, honoring `Retry-After` strictly; never blindly retry non-idempotent creates whose outcome is unknown!
4. Wrap `GitHubStorageProvider` outbound calls through `OperationScheduler.schedule(...)`.
