# US-016: Observability, Graceful Shutdown, Docker & V1 Release Verification

- **Status:** Pending
- **Phase:** Phase 3 — Efficiency, Memory Management & Operational Safety
- **Priority:** Critical (Wave 6 — Milestone 3 / V1 Acceptance Gate)
- **Blocked By:** `US-007`, `US-009`, `US-010`, `US-014`, `US-015`
- **Unblocks:** `US-019` (full v1 release baseline)
- **Parallelizable With:** `US-017`
- **Apps / Dirs:** `apps/server/src/lifecycle/`, `docker/`, `docs/`, `tests/`

---

## User Story

> **As a** production operator deploying GitDB v1,  
> **I want** complete observability metrics, redacted structured logs, deterministic SIGTERM/SIGINT draining, a hardened multi-stage Docker image, and automated security/performance/E2E tests,  
> **So that** GitDB v1 satisfies every reliability, durability, and resource-envelope acceptance criterion before launch.

---

## Context & Spec Traceability
- [Section 14 — Graceful shutdown and durability](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L551-L564)
- [Section 17 — Deployment](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L647-L688)
- [Section 19 — Observability](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L694-L706)
- [Section 21 — Testing strategy](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L728-L738)
- [Section 23 — Acceptance criteria for initial release](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L785-L801)

---

## Acceptance Criteria
1. All Section 19 metrics (request counts/latencies, GitHub quota/throttles, cache stats, RSS/V8/headroom/pressure evictions, commit SHA, write/coordinator stats, `server_draining`) are exposed safely with zero secret/payload leakage.
2. SIGTERM/SIGINT handler sets `draining=true`, fails `/health/ready` (`503`), rejects new writes, waits up to bounded deadline for in-flight operations, flushes logs, and exits with accurate status.
3. Multi-stage production Dockerfile builds `apps/admin` and `apps/server`, runs as non-root user, includes Git CLI + CA certificates, runs via `launcher.ts` with proper signal forwarding (`init`), and passes Docker health checks.
4. Security test suite, 512 MB / 800 MB / 2042 MB + shared-service memory tests, 1k–10k traversal benchmarks, and opt-in disposable-repo E2E suite pass cleanly; durability/recovery docs are written.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-054` | Implement structured logging, redaction, and Section 19 metrics | Pending | `apps/server/src/lifecycle/metrics.ts`, `logger.ts` | [TASK-054](./TASK-054-structured-logging-and-metrics-registry.md) |
| `TASK-055` | Implement SIGTERM/SIGINT graceful shutdown coordinator | Pending | `apps/server/src/lifecycle/shutdown.ts`, `tests/integration/shutdown.test.ts` | [TASK-055](./TASK-055-graceful-shutdown-coordinator.md) |
| `TASK-056` | Create production multi-stage Dockerfile and Compose config | Pending | `Dockerfile`, `docker/compose.yml`, `.dockerignore` | [TASK-056](./TASK-056-production-dockerfile-and-compose.md) |
| `TASK-057` | Execute v1 security, memory-envelope, E2E tests, and ops docs | Pending | `tests/security/*`, `tests/e2e/*`, `docs/OPERATIONS.md` | [TASK-057](./TASK-057-v1-security-perf-and-e2e-verification.md) |
