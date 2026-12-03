# TASK-003: Scaffold Package & App Directory Skeletons

- **Status:** Pending
- **User Story:** [US-001](./US-001-monorepo-workspace-and-ci.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `TASK-001`
- **Target Files:** `apps/server/*`, `apps/admin/*`, `packages/core/*`, `packages/provider-github/*`, `packages/provider-local-git/*`, `packages/schema/*`, `packages/client/*`, `examples/*`, `tests/*`, `docker/`

---

## Objective
Create every package/app directory, `package.json`, `tsconfig.json`, and placeholder `src/` layout matching Section 4 of the specification so parallel developers can work without structural conflicts.

## Detailed Implementation Steps
1. Create `packages/schema` (`@gitdb/schema`), `packages/core` (`@gitdb/core`), `packages/provider-github` (`@gitdb/provider-github`), `packages/provider-local-git` (`@gitdb/provider-local-git`), and `packages/client` (`@gitdb/client`):
   - Set explicit `"exports"`, `"main"`, `"types"`, `"files"`, `"@gitdb/*": "workspace:*"` internal workspace dependencies, and `tsconfig.json` extending `../../tsconfig.base.json` with explicit `references`.
   - Keep external dependencies minimal and non-native (`bson` in `schema`/`core`, `fastify` in `server`, React/Vite in `admin`).
2. Create `apps/server` (`@gitdb/server`) with subdirectories: `src/launcher.ts`, `src/app.ts`, `src/main.ts`, `src/routes/`, `src/auth/`, `src/middleware/`, `src/config/`, `src/lifecycle/`.
3. Create `apps/admin` (`@gitdb/admin`) with subdirectories: `src/pages/`, `src/components/`, `src/api/`, `src/state/`.
4. Create `packages/core/src/` subdirectories: `documents/`, `collections/`, `concurrency/`, `cache/`, `memory/`, `repository-state/`, `scheduler/`, `sync/`, `storage/`, `errors/`.
5. Create empty scaffold directories with `.gitkeep` where needed: `examples/node`, `examples/express`, `examples/nextjs-server`, `tests/unit`, `tests/integration`, `tests/fixtures`, `docker/`.

## Verification
- `tsc -b` builds all workspace packages cleanly with proper inter-package `.d.ts` resolution.
