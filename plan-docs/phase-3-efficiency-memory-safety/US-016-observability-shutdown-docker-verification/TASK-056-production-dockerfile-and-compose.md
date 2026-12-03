# TASK-056: Create Production Multi-Stage Dockerfile & Compose Configuration

- **Status:** Pending
- **User Story:** [US-016](./US-016-observability-shutdown-docker-verification.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `US-010`, `TASK-055`
- **Target Files:** `Dockerfile`, `docker/compose.yml`, `.dockerignore`

---

## Objective
Package GitDB server + React admin SPA in a minimal, non-root, signal-safe Docker image ready for ephemeral or volume-backed deployments.

## Detailed Implementation Steps
1. Write `.dockerignore` excluding `node_modules`, `.git`, `tests`, `plan-docs`, `.env*`, local data.
2. Write multi-stage `Dockerfile` on minimal supported Node.js LTS base (e.g., `node:22-bookworm-slim` or `node:22-alpine` with `git` + `ca-certificates` + `tini`/`dumb-init`):
   - **Builder stage:** enable Corepack (`corepack enable`), run `pnpm install --frozen-lockfile`, `pnpm run build` (compiles TS packages, server, and Vite `apps/admin` bundle), then run `pnpm --filter @gitdb/server --prod deploy /app/deploy` (creating a self-contained production directory with resolved workspace packages and no devDependencies or broken pnpm store symlinks).
   - **Runtime stage:** install `git` CLI and `ca-certificates` (for Phase 4 `local-git` compatibility and TLS), create non-root `gitdb` user, copy `/app/deploy` to `/app` (containing `dist/` and production `node_modules/`), and explicitly `COPY --from=builder /app/apps/admin/dist /app/admin-dist` (setting `GITDB_ADMIN_DIST_DIR=/app/admin-dist` or default path).
   - Set exec-form entrypoint running `node /app/dist/launcher.js`.
   - Add `HEALTHCHECK` probing `/health/live` or `/health/ready` appropriately.
3. Write `docker/compose.yml` matching Section 17.1 (`init: true`, `stop_grace_period: 60s`, optional `GITDB_GITHUB_PAT`, `GITDB_GITHUB_REPO`, `GITDB_ENCRYPTION_KEY`, `GITDB_MEMORY_MODE=constrained`).
4. Verify container builds, runs as non-root, serves Admin UI + API, and handles `docker stop` cleanly.
