# TASK-053: Implement Deadline Enforcement, Telemetry & Throttling Tests

- **Status:** Pending
- **User Story:** [US-015](./US-015-github-quota-scheduler.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-052`
- **Target Files:** `packages/core/tests/scheduler.test.ts`

---

## Objective
Ensure queued requests fail promptly with `429`/`503` when deadlines or budgets are exhausted, expose complete scheduler telemetry, and verify throttling behavior under tests.

## Detailed Implementation Steps
1. Reject queued tasks immediately if `cooldownUntilMs > requestDeadlineMs` (returning `RateLimitError` with accurate `retryAfterSeconds`) or queue depth is full (`503`).
2. Expose `getMetrics()`: `{ requestsTotal, remainingQuota, quotaLimit, retriesTotal, secondaryThrottlesTotal, failuresTotal, queueDepthByPriority }`.
3. Write tests using fake timers simulating primary exhaustion (`x-ratelimit-remaining: 0`), `Retry-After` secondary limits, priority preemption + anti-starvation, queue overflow `503`, and deadline timeout abort cleanup.
