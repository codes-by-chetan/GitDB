# TASK-057: Execute V1 Security, Memory-Envelope & Disposable-Repo E2E Verification

- **Status:** Pending
- **User Story:** [US-016](./US-016-observability-shutdown-docker-verification.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-054`, `TASK-055`, `TASK-056`
- **Target Files:** `tests/security/security.test.ts`, `tests/performance/memory-envelope.test.ts`, `tests/e2e/github-live.test.ts`, `docs/OPERATIONS.md`

---

## Objective
Validate every v1 acceptance criterion (Section 23) with automated security, memory-envelope, and opt-in real GitHub E2E tests, and document measured operational boundaries.

## Detailed Implementation Steps
1. **Security test suite (`tests/security/security.test.ts`):**
   - Admin auth bypass, bootstrap token single-use invalidation, CSRF missing/invalid token, API key scope escalation, public-repo credential persistence rejection, malicious collection/ID traversal, prototype pollution, oversized payload, PAT/encryption-key absence in logs/errors/responses.
2. **Performance & memory envelope suite (`tests/performance/memory-envelope.test.ts`):**
   - Measure actual Node RSS, V8 heap, and `Buffer` LRU stability under `constrained` (512 MB), `capped` (`800` / `2042` MB), and simulated shared-service pressure drops across 1k–10k cached/indexed items and concurrent reads/writes; record measured numbers in `docs/OPERATIONS.md`.
3. **Opt-in Disposable-Repo E2E suite (`tests/e2e/github-live.test.ts`):**
   - Gated behind explicit `GITDB_E2E_PAT` + `GITDB_E2E_REPO` env vars (skipped cleanly in standard CI); verifies full API CRUD, restart & `.gitdb/` hydration recovery on clean state, external commit invalidation, and graceful shutdown.
4. Write `docs/OPERATIONS.md` documenting native Node (`pnpm install --frozen-lockfile`, `pnpm run build`, `node apps/server/dist/launcher.js`) commands, durability guarantees on ephemeral vs persistent hosts, and backup/recovery of `GITDB_ENCRYPTION_KEY`.
