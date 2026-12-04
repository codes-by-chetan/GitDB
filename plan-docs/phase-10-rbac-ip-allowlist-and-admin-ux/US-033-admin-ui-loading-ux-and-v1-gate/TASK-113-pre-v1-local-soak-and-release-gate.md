# TASK-113: Execute Pre-V1 Local-Soak & Final V1 Release Acceptance Gate

- **Status:** Pending
- **User Story:** [US-033](./US-033-admin-ui-loading-ux-and-v1-gate.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `US-030`, `TASK-112`
- **Target Files:** `tests/integration/`, `tests/security/`, `tests/performance/`, `tests/e2e/`, `docs/OPERATIONS.md`, `docs/GITDB_PROJECT_SPECIFICATION.md`

---

## Objective
Run complete local-soak and acceptance verification across all new and existing GitDB capabilities before tagging and publishing v1.

## Detailed Implementation Steps
1. Verify full dual-mode parity (`github-api` & `local-git`):
   - Multi-database paths + legacy `'default'` migration
   - Atomic `applyBatch` commits + rollback on failure
   - Concurrent unique constraint races (`409`) & O(1) lookups
   - Referential integrity (`restrict`, `cascade`, `setNull`) + bounded `.populate()`
   - Mongo query/update security (ReDoS/NoSQL operator blocklist) & `pre`/`post` SDK hooks
   - DB Users/Roles RBAC + IPv4/IPv6 CIDR IP allowlist + anti-spoof header checks
   - Admin Studio UX (zero stale state while loading + full DB/Index/Security panels)
2. Run sustained memory-envelope verification under `constrained` (512 MB), `auto`, and `capped` profiles verifying zero RSS blowup across batch commits, index updates, and filtered queries.
3. Verify Docker build + health probes + native Windows/Linux runs, audit every `US-*` / `TASK-*` tracker status, and update `docs/OPERATIONS.md` + `README.md` with accurate v1 feature boundaries before publishing npm packages.

## Test Plan
- `pnpm run build`, `pnpm run typecheck`, `pnpm run lint`, `pnpm run format:check`, full `pnpm test`, Docker build smoke test, and opt-in live GitHub E2E run all pass with `0` failures or skipped assertions.
