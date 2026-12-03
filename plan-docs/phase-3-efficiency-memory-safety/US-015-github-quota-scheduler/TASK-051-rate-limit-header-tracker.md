# TASK-051: Implement Rate-Limit Header Tracker & Pacing

- **Status:** Pending
- **User Story:** [US-015](./US-015-github-quota-scheduler.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `US-004`, `US-005`
- **Target Files:** `packages/core/src/scheduler/rate-tracker.ts`

---

## Objective
Maintain live GitHub primary quota state and secondary-limit cooldown windows directly from HTTP response headers.

## Detailed Implementation Steps
1. Record `limit`, `remaining`, `resetAtEpochMs`, `cooldownUntilMs` (from `Retry-After` or `x-ratelimit-reset` when `remaining === 0`), and rolling content-mutation rate counter.
2. When `remaining` drops below safety threshold (e.g. `<10%`), pause background maintenance immediately while reserving remaining quota for interactive operations.
3. Track secondary-throttle counters (`secondaryThrottlesTotal`) and enforce minimum inter-mutation delay when secondary throttling occurs.
