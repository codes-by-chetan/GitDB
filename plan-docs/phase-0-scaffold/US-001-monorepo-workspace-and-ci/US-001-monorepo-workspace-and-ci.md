# US-001: Monorepo Workspace, Tooling & CI Foundation

- **Status:** Pending
- **Phase:** Phase 0 — Scaffold
- **Priority:** Critical (Wave 0 Foundation)
- **Blocked By:** None
- **Unblocks:** `US-002`, `US-003`
- **Parallelizable With:** None (single bootstrap step)
- **Packages / Apps:** Root monorepo, `apps/server`, `apps/admin`, `packages/core`, `packages/provider-github`, `packages/provider-local-git`, `packages/schema`, `packages/client`, `examples/*`, `tests/`

---

## User Story

> **As a** maintainer or implementation engineer,  
> **I want** a clean TypeScript monorepo using `pnpm` workspaces, project references, linting, formatting, testing, and CI,  
> **So that** multiple developers can build independent packages in parallel with consistent types, strict dependency isolation, and automated verification.

---

## Context & Spec Traceability
- [Section 0 — Instructions for an implementation agent](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L8-L18)
- [Section 4 — Source monorepo structure](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L106-L170)
- [Section 22 — Phase 0](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L742-L746)

---

## Acceptance Criteria
1. `pnpm-workspace.yaml` defines workspaces covering `apps/*`, `packages/*`, and `examples/*`, and root `package.json` pins `packageManager` (`pnpm@<version>`) and supported Node.js LTS `engines` constraints.
2. `tsconfig.base.json` enables strict TypeScript, ESM/NodeNext module resolution, project references (`composite: true`), and declaration emission.
3. All packages and apps listed in Section 4 exist with valid `package.json` (using `workspace:*` for internal `@gitdb/*` references), `tsconfig.json`, and clean `src/index.ts` entrypoints.
4. `pnpm run build`, `pnpm run lint`, `pnpm run typecheck`, and `pnpm test` execute cleanly across the workspace.
5. `.env.example` documents all supported env vars without any real secrets or default credentials.
6. GitHub Actions CI workflow installs via `pnpm/action-setup` + `pnpm install --frozen-lockfile` and validates typecheck, lint, build, and unit tests on push/PR.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-001` | Initialize pnpm workspaces and TS project references | Pending | `pnpm-workspace.yaml`, `.npmrc`, `package.json`, `tsconfig.base.json`, `tsconfig.json` | [TASK-001](./TASK-001-workspace-and-ts-config.md) |
| `TASK-002` | Configure ESLint, Prettier, and Vitest workspace | Pending | `eslint.config.*`, `.prettierrc`, `vitest.workspace.ts` | [TASK-002](./TASK-002-lint-format-and-vitest.md) |
| `TASK-003` | Scaffold workspace packages, apps, and test/example dirs | Pending | `apps/*`, `packages/*`, `examples/*`, `tests/*` | [TASK-003](./TASK-003-package-skeletons-and-exports.md) |
| `TASK-004` | Add `.env.example`, docs, `.gitignore`, and CI workflow | Pending | `.env.example`, `.gitignore`, `README.md`, `CONTRIBUTING.md`, `.github/workflows/ci.yml` | [TASK-004](./TASK-004-env-template-docs-and-ci.md) |
