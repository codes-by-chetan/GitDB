# US-015: GitHub Quota OperationScheduler & Backpressure

- **Status:** Pending
- **Phase:** Phase 3 — Efficiency, Memory Management & Operational Safety
- **Priority:** High (Wave 3/5 — Track D, parallelizable with Phase 2)
- **Blocked By:** `US-004`, `US-005`
- **Unblocks:** `US-016`
- **Parallelizable With:** `US-006`, `US-008`, `US-009`, `US-010`, `US-012`, `US-013`, `US-014`
- **Packages:** `packages/core/src/scheduler/`, `packages/provider-github`

---

## User Story

> **As a** GitDB server operating against GitHub's primary and secondary rate limits,  
> **I want** a central `OperationScheduler` tracking rate headers, prioritizing interactive traffic over background maintenance, and applying bounded concurrency and jittered backoff,  
> **So that** GitDB handles bursts gracefully, avoids secondary throttling bans, and fails fast with actionable `429`/`503` responses instead of hanging.

---

## Context & Spec Traceability
- [Section 10.1 — API budget and scheduler](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L461-L474)
- [Section 19 — Observability (GitHub metrics)](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L698)

---

## Acceptance Criteria
1. Tracks `x-ratelimit-limit`, `x-ratelimit-remaining`, `x-ratelimit-reset`, and `Retry-After` dynamically without hardcoding fixed quotas as universal.
2. Enforces bounded concurrency, configurable read/write pacing, and separate content-mutation throttling awareness (respecting secondary limits).
3. Prioritizes interactive reads & durable writes over background sync/metadata refresh while guaranteeing anti-starvation aging for background tasks.
4. Enforces per-request deadlines, returning `429 RateLimitError` or `503 ServiceUnavailableError` when queues/deadlines exceed limits—never hanging indefinitely.
5. Never uses multi-token rotation or multi-account pooling to evade GitHub rate limits.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-051` | Implement rate-limit header tracker and secondary limit pacing | Pending | `packages/core/src/scheduler/rate-tracker.ts` | [TASK-051](./TASK-051-rate-limit-header-tracker.md) |
| `TASK-052` | Implement priority queues, anti-starvation, and jittered backoff | Pending | `packages/core/src/scheduler/operation-scheduler.ts` | [TASK-052](./TASK-052-priority-queues-pacing-and-backoff.md) |
| `TASK-053` | Implement deadline enforcement, telemetry, and throttling tests | Pending | `packages/core/tests/scheduler.test.ts` | [TASK-053](./TASK-053-deadline-errors-metrics-and-tests.md) |
