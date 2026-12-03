# AGENTS.md — Context & Engineering Guidelines for AI Agents

> **Project:** GitDB — Self-hosted, GitHub-backed JSON document database server & client SDK  
> **Repository State:** Specification & phased implementation plan complete; **software implementation has not yet started** (Phase 0 `US-001` is the starting point).  
> **Primary Blueprint:** [GITDB_PROJECT_SPECIFICATION.md](./docs/GITDB_PROJECT_SPECIFICATION.md)  
> **Execution Roadmap:** [IMPLEMENTATION_PLAN.md](./plan-docs/IMPLEMENTATION_PLAN.md)

---

## 1. Ground Rules & Honesty Policy

1. **MUST / MUST NOT vs SHOULD / FUTURE:** Follow the requirement keywords in `docs/GITDB_PROJECT_SPECIFICATION.md`. Features under `FUTURE` (v2 batch commits, v3 query engine/secondary indexes, v4 distributed multi-writer/transactions, embedded direct-to-GitHub SDK) are **out of scope** for v1 unless explicitly requested.
2. **Never claim unimplemented work:** Only describe files, packages, endpoints, and passing tests that actually exist and were verified in the workspace.
3. **Never invent external entities:** Do not invent OAuth client IDs, production URLs, published npm registry packages, credentials, or licensing terms. All `@gitdb/*` package names are **provisional**; `LICENSE` is only created once an open-source license is explicitly selected.
4. **Keep dependencies minimal and non-native:** Prefer TypeScript on Node.js LTS with standard `node:crypto`, `node:child_process`, `bson`, `fastify`, and lightweight React/Vite tooling.

---

## 2. Tech Stack & Workspace Conventions

- **Runtime:** Node.js LTS (target Node 22+ so `process.constrainedMemory()` is available natively), strict ESM TypeScript (`NodeNext`), strict compiler flags.
- **Workspace Manager:** **`pnpm`** (`pnpm-workspace.yaml` covering `apps/*`, `packages/*`, `examples/*`; `"@gitdb/*": "workspace:*"` for internal links; `.npmrc` with strict dependency isolation).
  - Use `pnpm install`, `pnpm run build`, `pnpm run lint`, `pnpm run typecheck`, `pnpm test`.
  - In production Docker builds, use `pnpm --filter @gitdb/server --prod deploy /app/deploy` plus explicit copy of `apps/admin/dist`.
- **Architecture Separation:** Keep clean boundaries between:
  - `apps/server` — Fastify transport, auth, setup/hydration, `launcher.ts` V8 supervisor, static Admin SPA serving
  - `apps/admin` — React control-plane SPA (served at `/`, routes `/setup`, `/overview`, `/collections`, etc., keeping `/admin/*` cleanly for Admin API routes)
  - `packages/core` — storage-agnostic engine, locks, commit coordinator, `Buffer` LRU, `BoundedMetadataIndex`, `MemoryPlanner` & RSS watchdog, `OperationScheduler`, sync state machine
  - `packages/provider-github` — default `github-api` `StorageProvider`
  - `packages/provider-local-git` — opt-in `local-git` `StorageProvider` (Phase 4)
  - `packages/schema` — ObjectIds, `sha256-prefix-1x2`/`2x2` path derivation, security guards, ODM `Schema` & validation
  - `packages/client` — thin Mongoose-inspired HTTP SDK communicating **only** with the GitDB server

---

## 3. Non-Negotiable Architecture & Security Invariants

1. **PAT & Cold-Start Hydration:**
   - Check `GITDB_GITHUB_PAT` env var first; if absent, boot into `awaiting-github-setup` (`/health/ready` = `503`) and prompt for PAT in the bootstrap-authenticated Admin UI (`GITDB_BOOTSTRAP_TOKEN` / `GITDB_ADMIN_PASSWORD_HASH`).
   - Only after PAT verification and **private** repository selection does GitDB load or initialize `.gitdb/` (`config.json`, `settings.json`, `schemas/*.json`, `auth.json`, `secrets.enc.json`).
   - **NEVER** write `.gitdb/auth.json` or `.gitdb/secrets.enc.json` to a public repository.
   - **NEVER** commit raw/plaintext PATs, plaintext passwords/API keys, or `GITDB_ENCRYPTION_KEY` to any Git repository, logs, browser `localStorage`, or API responses.
   - Route high-frequency audit events to structured stdout logs, not per-event Git commits.
2. **Concurrency & Durability:**
   - Single server process is the sole intended writer per repo/branch.
   - Per-document async locks serialize mutations to the same `(collection, id)`.
   - `RepoCommitCoordinator` serializes **all** branch-mutating commits (both documents and `.gitdb/*` control-plane files).
   - Never silently overwrite conflicts: enforce `absent` / `revision` preconditions (`409` / `412`); require `If-Match` by default on updates/deletes; never acknowledge v1 writes before remote GitHub confirmation; never force-push (`--force`) in `local-git` mode.
3. **Memory Management (512 MB Default + Adaptive/Capped):**
   - Default profile is **`constrained` (512 MB)**.
   - Support opt-in **`auto`** (self-inspects OS/cgroup headroom directly in Node via `process.constrainedMemory()`, cgroup v1/v2, `/proc/meminfo` `MemAvailable`, `os.freemem()`/`os.totalmem()` — **never** depend on Docker config files) and **`capped`** (user RAM limit e.g. `800` or `2042` MB).
   - Shared-service rule: always clamp effective ceiling below `min(profileCapMb, hardwareCeilingMb, hostShareMb)` using `hostShareMb = selfRssMb + max(0, availableHeadroomMb - osAndSiblingReserveMb)` with immediate shrinkage and 30–60s expansion hysteresis.
   - Primary clean-document LRU MUST store UTF-8 `Buffer`s for exact `byteLength` accounting (avoiding 3×–5× V8 parsed-object amplification). `BoundedMetadataIndex` MUST stay byte/entry-bounded.
   - `apps/server/src/launcher.ts` aligns `--max-old-space-size` at worker startup/expansion; RSS watchdog trims caches at ~85% and sheds non-essential reads (`503` + `Retry-After`) at ~92%.
4. **Safe Git CLI (`provider-local-git`):**
   - Always use `spawn`/`execFile` with `shell: false`, `GIT_TERMINAL_PROMPT=0`, SSRF-allowlisted `https://github.com/...` URLs, transient cross-platform `GIT_ASKPASS` (zero PAT in CLI args or `.git/config`), disabled hooks/symlinks, and `MemoryPlanner` pack limits.

---

## 4. Agent Workflow & Status Tracking Protocol

1. **Pick Work by Dependency Wave:** Consult [IMPLEMENTATION_PLAN.md](./plan-docs/IMPLEMENTATION_PLAN.md) and check `Blocked By` before starting any `US-*` or `TASK-*`. Multiple agents/devs should work on separate tracks in the same wave to avoid merge conflicts.
2. **Maintain Status Trackers:** Every User Story (`US-*.md`) and Task (`TASK-*.md`) contains a `- **Status:**` header (`Pending | In Progress | Blocked | Done`).
   - When starting a task, set its status (and parent US if `Pending`) to `In Progress`.
   - When finished and verified with tests/lint/build, mark `Done` in:
     1. The `TASK-*.md` file header
     2. The parent `US-*.md` task table (and story header once all tasks pass)
     3. The Master Index in `plan-docs/IMPLEMENTATION_PLAN.md`
3. **Never Skip Verification:** Write and run unit/integration/security tests specified in each task's `## Test Plan` before marking `Done`. Report only observed test output.
