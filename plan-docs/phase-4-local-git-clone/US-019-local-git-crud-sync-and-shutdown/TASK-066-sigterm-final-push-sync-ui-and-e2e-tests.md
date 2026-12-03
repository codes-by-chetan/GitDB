# TASK-066: Wire SIGTERM Final Push, Sync Manager API/UI & Phase 4 E2E Tests

- **Status:** Pending
- **User Story:** [US-019](./US-019-local-git-crud-sync-and-shutdown.md)
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`)
- **Blocked By:** `TASK-065`, `US-016`
- **Target Files:** `apps/server/src/routes/admin-sync.ts`, `apps/admin/src/pages/SyncPage.tsx`, `apps/server/src/lifecycle/shutdown.ts`, `tests/integration/local-git.test.ts`, `tests/e2e/local-git-live.test.ts`

---

## Objective
Complete Phase 4 operational integration: Sync Manager REST + UI controls, Section 19 `local-git` metrics, SIGTERM final push drain, and full conflict/recovery/E2E tests.

## Detailed Implementation Steps
1. Wire `GET /admin/sync/status`, `POST /admin/sync/push`, and `POST /admin/sync/fetch` into `SyncCoordinator` and update `SyncPage.tsx` to show HEAD SHAs, pending commits, disk free space, last error, and manual safe Fetch / Push triggers.
2. Register Section 19 `local-git` metrics in `metrics.ts` (`local_head`, `remote_head`, `pending_commits`, `last_successful_fetch_timestamp`, `last_successful_push_timestamp`, `sync_errors_total`, `disk_free_bytes`).
3. Hook `SyncCoordinator.drainAndFinalPush(remainingDeadlineMs)` into `shutdown.ts` `onBeforeClose`: stop periodic fetch timer, finish active local commit, attempt final safe push if pending commits exist, and exit non-zero (with `final_sync_success = 0`) if push failed or timed out.
4. Write comprehensive Phase 4 test suites (local bare-remote integration tests + opt-in disposable GitHub repo E2E tests):
   - Preflight failure on missing Git CLI / low disk / low memory headroom.
   - Activation -> CRUD -> rollback on failed clone preserving `github-api`.
   - Non-fast-forward remote divergence stops cleanly without `--force`.
   - SIGTERM during active push drains cleanly or reports incomplete sync accurately.
   - Switch back from `local-git` to `github-api` safely.
