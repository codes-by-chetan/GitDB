# Contributing to GitDB

Thank you for contributing to GitDB.

## Development Prerequisites

- **Node.js:** `>= 22.0.0` (LTS; see `.nvmrc`)
- **Package Manager:** `pnpm` (`pnpm-workspace.yaml` with strict dependency isolation)

## Local Setup

```bash
pnpm install
pnpm run build
pnpm run lint
pnpm run format:check
pnpm test
```

## Workspace Structure & Conventions

- `apps/server` — Fastify HTTP server, auth, repository hydration, `launcher.ts` supervisor
- `apps/admin` — React + Vite Admin dashboard
- `packages/schema` — BSON ObjectIds, SHA-256 paths, payload guards, ODM `Schema`
- `packages/core` — Engine, locks, commit coordinator, `Buffer` LRU, `MemoryPlanner`, `OperationScheduler`
- `packages/provider-github` — GitHub REST/Trees storage provider
- `packages/provider-local-git` — Hardened Git CLI storage provider
- `packages/client` — Thin HTTP client SDK
- `plan-docs/` — Phased implementation plan, User Stories (`US-*`), and Tasks (`TASK-*`)

## Security & Quality Rules

1. **Never commit secrets:** Do not commit `.env`, GitHub PATs, private repository data, or `GITDB_ENCRYPTION_KEY`.
2. **Use `spawn`/`execFile` (`shell: false`):** `exec` and `execSync` are blocked by ESLint to prevent command injection.
3. **Follow plan dependencies & status trackers:** Check `plan-docs/IMPLEMENTATION_PLAN.md` (`Blocked By`) before starting work, and keep `Status` updated across `TASK-*`, `US-*`, and `IMPLEMENTATION_PLAN.md` alongside tests.
4. **Provisional naming:** `@gitdb/*` package names are provisional until verified for public registry publication.
