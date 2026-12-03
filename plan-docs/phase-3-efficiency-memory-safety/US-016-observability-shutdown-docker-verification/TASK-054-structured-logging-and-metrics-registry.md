# TASK-054: Implement Structured Logging & Section 19 Metrics Registry

- **Status:** Pending
- **User Story:** [US-016](./US-016-observability-shutdown-docker-verification.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `US-007`, `US-009`, `US-014`, `US-015`
- **Target Files:** `apps/server/src/lifecycle/logger.ts`, `apps/server/src/lifecycle/metrics.ts`

---

## Objective
Collect and expose all v1 observability metrics and redacted structured logs without leaking tokens, encryption keys, or private document payloads.

## Detailed Implementation Steps
1. Configure Pino/Fastify structured JSON logger with redaction paths (`req.headers.authorization`, `req.headers.cookie`, `req.headers['x-gitdb-api-key']`, `body.pat`, `body.password`, `body.value`) plus recursive regex sanitizer for `github_pat_` / `ghp_` / `gdb_live_`.
2. Implement lightweight dependency-free metrics registry tracking every Section 19 metric:
   - `gitdb_requests_total` (by route/status) & latency histogram
   - `github_requests_total`, `github_rate_remaining`, `github_secondary_throttles_total`, retries
   - `cache_hits_total`, misses, evictions, `Buffer` cache bytes + `BoundedMetadataIndex` bytes
   - `process_rss_bytes`, `v8_heap_used_bytes`, `v8_heap_limit_bytes`, `memory_effective_cap_bytes`, `system_available_headroom_bytes`, `memory_pressure_evictions_total`
   - `repository_observed_commit_sha`, last refresh time
   - `writes_in_flight`, `write_conflicts_total`, coordinator queue length
   - `server_draining`, shutdown duration
3. Expose Prometheus text format + JSON snapshot on authenticated `/admin/metrics` (and optional internal `/metrics` flag if explicitly enabled).
