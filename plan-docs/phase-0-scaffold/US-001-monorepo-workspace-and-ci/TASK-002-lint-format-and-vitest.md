# TASK-002: Configure ESLint, Prettier & Vitest Workspace

- **Status:** Pending
- **User Story:** [US-001](./US-001-monorepo-workspace-and-ci.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `TASK-001`
- **Target Files:** `eslint.config.mjs`, `.prettierrc`, `.prettierignore`, `vitest.config.ts`

---

## Objective
Establish unified code quality, formatting, and test runner tooling across all TypeScript packages and React frontend code.

## Detailed Implementation Steps
1. Configure flat ESLint (`eslint.config.mjs`) with `@typescript-eslint`:
   - Enforce no `any` leaks on public boundaries, no unused variables, explicit promise handling (`no-floating-promises`, `no-misused-promises`), and import hygiene.
   - Add security lint rules forbidding `eval`, `new Function`, and `child_process.exec` (forcing `execFile`/`spawn` with `shell: false` in `provider-local-git`).
2. Configure Prettier (`.prettierrc` + `.prettierignore` excluding `dist/`, `coverage/`, `node_modules/`).
3. Configure Vitest (`vitest.config.ts`) supporting workspace unit tests under `packages/*/tests` and `apps/*/tests` plus root `tests/unit`, `tests/integration`.
4. Add a smoke unit test verifying Vitest executes across workspaces.

## Verification
- `pnpm run lint`, `pnpm run format:check`, and `pnpm test` execute cleanly with zero errors.
