# TASK-021: Implement Private-Repo Guard & `.gitdb/` Hydration

- **Status:** Pending
- **User Story:** [US-006](./US-006-auth-encryption-and-repo-hydration.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-019`, `TASK-020`, `US-004`, `US-005`
- **Target Files:** `apps/server/src/config/repo-hydrator.ts`, `apps/server/tests/repo-hydrator.test.ts`

---

## Objective
Implement the repository selection, private-repo security verification, and `.gitdb/` hydration/initialization pipeline that restores configs, schemas, memory settings, hashed credentials, and encrypted secrets across ephemeral restarts.

## Detailed Implementation Steps
1. **`connectAndHydrateRepository({ pat, owner, repo, branch })`:**
   - Verify repository metadata via GitHub API: check `permissions.push === true` and verify `private === true` before allowing credential/secret persistence!
   - If `private === false`: block `.gitdb/auth.json` and `.gitdb/secrets.enc.json` creation/sync with a clear `ForbiddenError` / `ConfigurationError` (requiring a private repository).
2. **Hydration vs Initialization:**
   - Read `.gitdb/config.json`:
     - If present: validate `formatVersion` via `validateRepoConfig()`; load `.gitdb/settings.json` (applying memory profile/cap, limits, timeouts, cache, sync settings), `.gitdb/schemas/*.json` into `SchemaRegistry`, `.gitdb/auth.json` (admin hash + API keys), and `.gitdb/secrets.enc.json` (decrypt via `GITDB_ENCRYPTION_KEY`, restoring persisted session-signing secret and integration secrets; fail loudly without corrupting repo if key is missing/mismatched!).
     - If absent (new repo): create default `.gitdb/config.json` (`sha256-prefix-1x2`), default `.gitdb/settings.json` (`memory.mode = 'constrained'`, default limits/timeouts), initial `.gitdb/auth.json` (if admin password was set), and initial `.gitdb/secrets.enc.json` (generated session-signing secret when `GITDB_ENCRYPTION_KEY` is present) atomically through `RepoCommitCoordinator`.
3. Provide `.gitdb/*` persistence helpers (`saveSettings()`, `saveSchema(collection, schema)`, `saveAuthState()`, `saveEncryptedSecrets()`) so all admin updates commit back to the repo safely through `RepoCommitCoordinator`.
4. Support full automatic boot hydration when both `GITDB_GITHUB_PAT` and `GITDB_GITHUB_REPO` are set in env!

## Test Plan
- Verify existing private repo hydrates schemas, settings, API keys, admin hash, and encrypted secrets on ephemeral restart.
- Verify fresh private repo initializes `.gitdb/` cleanly.
- Verify public repo is blocked from writing `.gitdb/auth.json` / `secrets.enc.json`.
- Verify wrong/missing `GITDB_ENCRYPTION_KEY` fails `.gitdb/secrets.enc.json` decryption safely without mutating the repo.
