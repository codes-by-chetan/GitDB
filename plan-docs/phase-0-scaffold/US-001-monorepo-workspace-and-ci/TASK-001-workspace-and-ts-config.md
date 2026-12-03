# TASK-001: Initialize pnpm Workspaces & TypeScript Project References

- **Status:** Pending
- **User Story:** [US-001](./US-001-monorepo-workspace-and-ci.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** None
- **Target Files:** `pnpm-workspace.yaml`, `.npmrc`, `package.json`, `tsconfig.base.json`, `tsconfig.json`, `.nvmrc`

---

## Objective
Create the root monorepo configuration with `pnpm` workspaces (`pnpm-workspace.yaml`), strict dependency isolation, and incremental TypeScript project references so inter-package imports compile cleanly and fast.

## Detailed Implementation Steps
1. Verify supported Node.js LTS version (recommend Node 22 LTS so `process.constrainedMemory()` is present natively) and pin in `.nvmrc` and `package.json#engines`; pin `"packageManager": "pnpm@..."` in root `package.json` for Corepack/CI alignment.
2. Create `pnpm-workspace.yaml` with `packages: ["apps/*", "packages/*", "examples/*"]` and `.npmrc` with strict isolation defaults (`strict-peer-dependencies=true`, `auto-install-peers=false`, keeping source app dependencies explicit).
3. Create root `package.json` (`"private": true`, `"type": "module"`, no npm `"workspaces"` field):
   - Scripts: `build` (`pnpm exec tsc -b`), `typecheck` (`pnpm exec tsc -b --noEmit`), `clean`, `lint`, `format:check`, `test` (plus `pnpm -r` filters where helpful).
4. Create `tsconfig.base.json`:
   - `"strict": true`, `"noUncheckedIndexedAccess": true`, `"exactOptionalPropertyTypes": true`, `"target": "ES2023"`, `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`, `"composite": true`, `"declaration": true`, `"declarationMap": true`, `"sourceMap": true`, `"skipLibCheck": true`.
5. Create root `tsconfig.json` (`"files": []`) referencing all workspace `tsconfig.json` packages so `tsc -b` builds dependencies in topological order (`schema` -> `core` -> `provider-*` -> `server`, `schema` -> `client`).
6. Ensure provisional `@gitdb/*` naming notice is recorded in README/package metadata before any public package registry publish.

## Verification
- Run `pnpm install` (generating `pnpm-lock.yaml`) and `pnpm run build` cleanly with exit code 0.
