# TASK-020: Implement PAT Resolution & Optional Encrypted Host Cache

- **Status:** Pending
- **User Story:** [US-006](./US-006-auth-encryption-and-repo-hydration.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-019`
- **Target Files:** `apps/server/src/config/pat-store.ts`, `apps/server/tests/pat-store.test.ts`

---

## Objective
Resolve the GitHub PAT safely across env vars, optional encrypted local disk (`GITDB_DATA_DIR`), and process memory for ephemeral setups without ever writing the PAT into Git.

## Detailed Implementation Steps
1. **Resolution Priority Order:**
   - (1) `process.env.GITDB_GITHUB_PAT` (never persisted to repo; masked in all inspection helpers).
   - (2) If `GITDB_DATA_DIR` is writable and `GITDB_ENCRYPTION_KEY` is present, check encrypted host file `${GITDB_DATA_DIR}/host-pat.enc.json`.
   - (3) Otherwise enter `awaiting-github-setup` state and await authenticated Admin UI submission (`setRuntimePat(pat)`).
2. **Host-cache write on Admin PAT entry:**
   - Verify PAT via `GitHubProvider.health()` / `listAccessibleRepositories` before accepting.
   - Store in secure process runtime state; if `GITDB_DATA_DIR` + `GITDB_ENCRYPTION_KEY` exist, persist encrypted locally (mode `0o600`), else hold in memory only and log clear notice that container is ephemeral without `GITDB_GITHUB_PAT`.
3. Provide masked display helper (`maskToken(pat)` -> `'github_pat_...abcd'`) so no UI/API/log ever sees the token.

## Test Plan
- Verify env PAT takes precedence over host cache.
- Verify ephemeral cold start without env PAT starts cleanly in `awaiting-github-setup`.
- Verify host-cached PAT decrypts on restart when `GITDB_DATA_DIR` + `GITDB_ENCRYPTION_KEY` are supplied.
