# TASK-004: Add `.env.example`, Repository Docs & CI Workflow

- **Status:** Pending
- **User Story:** [US-001](./US-001-monorepo-workspace-and-ci.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `TASK-002`, `TASK-003`
- **Target Files:** `.env.example`, `.gitignore`, `README.md`, `CONTRIBUTING.md`, `.github/workflows/ci.yml`

---

## Objective
Configure safe ignore rules, documented environment variable templates, contributor guidance, and automated CI checks before feature development begins.

## Detailed Implementation Steps
1. Create `.gitignore` excluding `node_modules/`, `dist/`, `.env`, `.env.*` (except `.env.example`), `data/`, temporary clone directories, and `*.tsbuildinfo`.
2. Create `.env.example` (no real secrets/tokens) documenting:
   - `NODE_ENV`, `PORT`, `HOST`, `GITDB_DATA_DIR`
   - `GITDB_ENCRYPTION_KEY`, `GITDB_BOOTSTRAP_TOKEN`, `GITDB_ADMIN_PASSWORD_HASH`
   - `GITDB_GITHUB_PAT` (optional), `GITDB_GITHUB_REPO` (optional), `GITDB_GITHUB_BRANCH` (optional)
   - `GITDB_MEMORY_MODE=constrained`, `GITDB_MEMORY_CAP_MB` (commented)
3. Update existing root `README.md` and `AGENTS.md` (already created at repo root) once concrete `pnpm` scripts are implemented, and write `CONTRIBUTING.md` (dev workflow, branch/PR checks, security rules against committing PATs/keys).
4. Create `.github/workflows/ci.yml` using `pnpm/action-setup` + `actions/setup-node` (`cache: 'pnpm'`), running `pnpm install --frozen-lockfile`, `pnpm run lint`, `pnpm run format:check`, `pnpm run build`, and `pnpm test` on Node LTS.

## Verification
- Confirm `.env.example` contains zero secrets and CI YAML passes syntax validation.
