# GitDB — Phased Implementation Plan & Dependency Roadmap

> **Source Specification:** [GITDB_PROJECT_SPECIFICATION.md](../docs/GITDB_PROJECT_SPECIFICATION.md)  
> **Workspace Manager:** `pnpm` (`pnpm-workspace.yaml`, `workspace:*` internal links)  
> **Scope:** Phase 0 through Phase 4 (v1 API-backed core + v1.x opt-in `local-git` clone mode)  
> **Created:** 2026-12-03

---

## 1. How This Plan Is Organized

All work is structured under `plan-docs/` into phase directories, each containing self-contained User Story folders (`US-XXX-.../`) with one `US-XXX-...md` story specification and granular `TASK-XXX-...md` implementation files directly under it:

```text
plan-docs/
├── IMPLEMENTATION_PLAN.md
├── phase-0-scaffold/
│   ├── US-001-monorepo-workspace-and-ci/
│   ├── US-002-shared-schema-and-validation/
│   └── US-003-core-contracts-and-errors/
├── phase-1-core-api-crud/
│   ├── US-004-github-api-provider/
│   ├── US-005-concurrency-and-write-coordinator/
│   ├── US-006-auth-encryption-and-repo-hydration/
│   └── US-007-fastify-rest-api-and-openapi/
├── phase-2-sdk-and-admin/
│   ├── US-008-client-sdk-odm/
│   ├── US-009-admin-control-plane-api/
│   ├── US-010-react-admin-dashboard/
│   └── US-011-example-applications/
├── phase-3-efficiency-memory-safety/
│   ├── US-012-buffer-lru-cache-and-dedup/
│   ├── US-013-bounded-metadata-and-change-detection/
│   ├── US-014-adaptive-memory-planner-and-watchdog/
│   ├── US-015-github-quota-scheduler/
│   └── US-016-observability-shutdown-docker-verification/
└── phase-4-local-git-clone/
    ├── US-017-safe-git-cli-wrapper/
    ├── US-018-storage-preflight-and-mode-state-machine/
    └── US-019-local-git-crud-sync-and-shutdown/
```

---

## 2. User Story Dependency Graph

```mermaid
flowchart TD
    US001["US-001: Monorepo & CI (P0)"]
    US002["US-002: Shared Schema & Validation (P0)"]
    US003["US-003: Core Contracts & Errors (P0)"]

    US004["US-004: GitHub API Provider (P1)"]
    US005["US-005: Concurrency & Write Coordinator (P1)"]
    US006["US-006: Auth, Crypto & Repo Hydration (P1)"]
    US-007["US-007: Fastify REST API & OpenAPI (P1)"]

    US008["US-008: Client SDK / ODM (P2)"]
    US009["US-009: Admin Control-Plane API (P2)"]
    US010["US-010: React Admin Dashboard (P2)"]
    US011["US-011: Example Applications (P2)"]

    US012["US-012: Buffer LRU & In-Flight Dedup (P3)"]
    US013["US-013: Bounded Metadata & Change Detection (P3)"]
    US014["US-014: Memory Planner, Launcher & Watchdog (P3)"]
    US015["US-015: GitHub Quota Scheduler (P3)"]
    US016["US-016: Observability, Shutdown, Docker & V1 Gate (P3)"]

    US017["US-017: Safe Git CLI Wrapper (P4)"]
    US018["US-018: Preflight & Mode State Machine (P4)"]
    US019["US-019: Local-Git CRUD, Sync & Shutdown (P4)"]

    US001 --> US002
    US001 --> US003

    US002 --> US004
    US003 --> US004
    US003 --> US005

    US002 --> US006
    US003 --> US006
    US004 --> US006
    US005 --> US006

    US005 --> US007
    US006 --> US007

    US002 --> US008
    US003 --> US008
    US007 --> US008
    US008 --> US011

    US006 --> US009
    US007 --> US009
    US009 --> US010

    US005 --> US012
    US004 --> US013
    US012 --> US013
    US012 --> US014
    US013 --> US014

    US004 --> US015
    US005 --> US015

    US007 --> US016
    US009 --> US016
    US010 --> US016
    US014 --> US016
    US015 --> US016

    US003 --> US017
    US014 --> US017
    US006 --> US018
    US014 --> US018
    US017 --> US018
    US017 --> US019
    US018 --> US019
    US016 --> US019
```

---

## 3. Multi-Developer Parallel Execution Plan (Waves & Swimlanes)

Assign stories using the waves below so independent developers never block each other or edit overlapping directories at the same time.

| Wave | Parallel Tracks (Assign 1 Dev per Track) | Blocked By | Directory Ownership (No Overlap) |
|---|---|---|---|
| **Wave 0** | **Track 1:** `US-001` | None | Root configs, `.github/`, skeleton dirs |
| **Wave 1** | **Track A:** `US-002`<br>**Track B:** `US-003` | `US-001` | Track A: `packages/schema`<br>Track B: `packages/core/src/errors`, `storage`, `config-types` |
| **Wave 2** | **Track A:** `US-004`<br>**Track B:** `US-005` | `US-002`, `US-003` (`US-005` only needs `US-003`) | Track A: `packages/provider-github`<br>Track B: `packages/core/src/concurrency`, `documents` |
| **Wave 3** | **Track A:** `US-006`<br>**Track B (Early P3):** `US-012`<br>**Track C (Early P3):** `US-015` | Track A: `US-002..005`<br>Track B: `US-005`<br>Track C: `US-004`, `US-005` | Track A: `apps/server/src/auth`, `config`<br>Track B: `packages/core/src/cache`<br>Track C: `packages/core/src/scheduler` |
| **Wave 4** | **Track A:** `US-007`<br>**Track B (cont.):** `US-013` | Track A: `US-005`, `US-006`<br>Track B: `US-004`, `US-012` | Track A: `apps/server/src/routes`, `app.ts`, `middleware`<br>Track B: `packages/core/src/repository-state` |
| **Wave 5** | **Track A (SDK):** `US-008` → `US-011`<br>**Track B (Admin):** `US-009` → `US-010`<br>**Track C (Memory):** `US-014` | `US-007` (for A & B); `US-012`, `US-013` (for C) | Track A: `packages/client`, `examples/`<br>Track B: `apps/server/src/routes/admin.ts`, `apps/admin/`<br>Track C: `packages/core/src/memory`, `apps/server/src/launcher.ts` |
| **Wave 6** | **Track A (V1 Gate):** `US-016`<br>**Track B (Phase 4 Prep):** `US-017` | `US-016`: `US-007, 009, 010, 014, 015`<br>`US-017`: `US-003, 014` | Track A: `apps/server/src/lifecycle`, `docker/`, `tests/`<br>Track B: `packages/provider-local-git` |
| **Wave 7** | **Track A:** `US-018` → `US-019` | `US-016`, `US-017`, `US-006` | `packages/core/src/sync`, `packages/provider-local-git`, admin sync wiring |

### Coordination Rules for Parallel Developers
1. **Contract freeze before Wave 2:** `US-002` and `US-003` define the canonical types (`StorageProvider`, `CommitResult`, `DomainError`, `.gitdb/*` schemas). Merge both before starting Waves 2+.
2. **Engine wiring boundary:** `US-012` (Cache), `US-013` (Metadata), `US-014` (Memory), and `US-015` (Scheduler) expose clean interfaces from `packages/core`; wire them into `GitDBEngine` and `apps/server` cleanly in Wave 5/6 integration PRs to avoid merge conflicts in `engine.ts`.
3. **Admin endpoint stubs in Phase 2 vs Phase 4:** `US-009` exposes `/admin/storage/status` (returning `github-api` active, `local-git` unavailable until Phase 4) and `/admin/system/memory` + `/admin/settings/memory` using the configuration interface that `US-014` backs with live probes and watchdog enforcement.

---

## 4. Critical Path & Milestones

- **Critical Path (minimum sequential duration):**  
  `US-001` → `US-003` → `US-005` → `US-006` → `US-007` → `US-009` → `US-010` → `US-016` → `US-018` → `US-019`
- **Milestone 1 (End of Phase 1 / Wave 4):** Working single-server `github-api` CRUD with strict SHA preconditions, PAT bootstrap (env or setup route), private-repo `.gitdb/` hydration, and scoped API keys.
- **Milestone 2 (End of Phase 2 / Wave 5):** Complete `@gitdb/client` SDK, React Admin UI (setup, repo picker, schemas, API keys, memory controls), and 3 runnable examples.
- **Milestone 3 (End of Phase 3 / Wave 6 — V1 Release Gate):** 512 MB default + `auto`/`capped` shared-service memory planner, `launcher.ts` `--max-old-space-size` alignment, RSS watchdog, `Buffer` LRU, `BoundedMetadataIndex`, GitHub quota scheduler, SIGTERM drain, Docker build, security/perf/E2E tests passing.
- **Milestone 4 (End of Phase 4 / Wave 7 — V1.x Local Git Clone):** Safe Git CLI wrapper, preflight checks, rollback-safe activation state machine, remote-confirmed `local-git` writes, fetch/reconcile sync, and SIGTERM final push.

---

## 5. Status Tracking Convention & Master Index

Every User Story (`US-*.md`) and Task (`TASK-*.md`) carries a `- **Status:**` field using one of four standard states:
- `Pending` — Ready for work once dependencies in `Blocked By` are `Done`.
- `In Progress` — Actively assigned and under development.
- `Blocked` — Waiting on a dependency or open decision.
- `Done` — Implemented, tested, linted, and verified against acceptance criteria.

When completing a task, update its `- **Status:**`, the task row in its parent `US-*.md`, and the Master Index below.

### Phase 0 — Scaffold, Contracts & Core Foundations
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-001` | Monorepo Workspace, Tooling & CI Foundation | Pending | `TASK-001`..`TASK-004` | None | [US-001](./phase-0-scaffold/US-001-monorepo-workspace-and-ci/US-001-monorepo-workspace-and-ci.md) |
| `US-002` | Shared Schema Package, ID/Path Validation & Security Guards | Pending | `TASK-005`..`TASK-008` | `US-001` | [US-002](./phase-0-scaffold/US-002-shared-schema-and-validation/US-002-shared-schema-and-validation.md) |
| `US-003` | Core Domain Errors & StorageProvider Contract | Pending | `TASK-009`..`TASK-011` | `US-001` | [US-003](./phase-0-scaffold/US-003-core-contracts-and-errors/US-003-core-contracts-and-errors.md) |

### Phase 1 — Functional API-Backed CRUD & Repo-Hydrated Bootstrap
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-004` | GitHub API Storage Provider | Pending | `TASK-012`..`TASK-015` | `US-002`, `US-003` | [US-004](./phase-1-core-api-crud/US-004-github-api-provider/US-004-github-api-provider.md) |
| `US-005` | Concurrency Locks & Single-Repo Commit Coordinator | Pending | `TASK-016`..`TASK-018` | `US-003` | [US-005](./phase-1-core-api-crud/US-005-concurrency-and-write-coordinator/US-005-concurrency-and-write-coordinator.md) |
| `US-006` | Auth, Encryption & Cold-Start Repo Hydration | Pending | `TASK-019`..`TASK-022` | `US-002`, `US-003`, `US-004`, `US-005` | [US-006](./phase-1-core-api-crud/US-006-auth-encryption-and-repo-hydration/US-006-auth-encryption-and-repo-hydration.md) |
| `US-007` | Fastify REST API, Health Endpoints & OpenAPI | Pending | `TASK-023`..`TASK-026` | `US-005`, `US-006` | [US-007](./phase-1-core-api-crud/US-007-fastify-rest-api-and-openapi/US-007-fastify-rest-api-and-openapi.md) |

### Phase 2 — Client SDK, Admin Dashboard & Examples
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-008` | Mongoose-Inspired TypeScript Client SDK | Pending | `TASK-027`..`TASK-030` | `US-002`, `US-003`, `US-007` | [US-008](./phase-2-sdk-and-admin/US-008-client-sdk-odm/US-008-client-sdk-odm.md) |
| `US-009` | Admin Control-Plane API Endpoints | Pending | `TASK-031`..`TASK-033` | `US-006`, `US-007` | [US-009](./phase-2-sdk-and-admin/US-009-admin-control-plane-api/US-009-admin-control-plane-api.md) |
| `US-010` | React Admin Panel SPA | Pending | `TASK-034`..`TASK-037` | `US-009` | [US-010](./phase-2-sdk-and-admin/US-010-react-admin-dashboard/US-010-react-admin-dashboard.md) |
| `US-011` | Example Applications & Integration Guides | Pending | `TASK-038`..`TASK-040` | `US-008` | [US-011](./phase-2-sdk-and-admin/US-011-example-applications/US-011-example-applications.md) |

### Phase 3 — Efficiency, Adaptive Memory Management & Operational Safety
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-012` | Buffer-Backed LRU Cache & In-Flight Read Deduplication | Pending | `TASK-041`..`TASK-043` | `US-005` | [US-012](./phase-3-efficiency-memory-safety/US-012-buffer-lru-cache-and-dedup/US-012-buffer-lru-cache-and-dedup.md) |
| `US-013` | Bounded Metadata Index & Hierarchical Change Detection | Pending | `TASK-044`..`TASK-046` | `US-004`, `US-012` | [US-013](./phase-3-efficiency-memory-safety/US-013-bounded-metadata-and-change-detection/US-013-bounded-metadata-and-change-detection.md) |
| `US-014` | Self-Inspecting Memory Planner, Launcher & RSS Watchdog | Pending | `TASK-047`..`TASK-050` | `US-012`, `US-013` | [US-014](./phase-3-efficiency-memory-safety/US-014-adaptive-memory-planner-and-watchdog/US-014-adaptive-memory-planner-and-watchdog.md) |
| `US-015` | GitHub Quota OperationScheduler & Backpressure | Pending | `TASK-051`..`TASK-053` | `US-004`, `US-005` | [US-015](./phase-3-efficiency-memory-safety/US-015-github-quota-scheduler/US-015-github-quota-scheduler.md) |
| `US-016` | Observability, Graceful Shutdown, Docker & V1 Verification | Pending | `TASK-054`..`TASK-057` | `US-007`, `US-009`, `US-010`, `US-014`, `US-015` | [US-016](./phase-3-efficiency-memory-safety/US-016-observability-shutdown-docker-verification/US-016-observability-shutdown-docker-verification.md) |

### Phase 4 — Optional Local Git Clone (`local-git`, v1.x)
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-017` | Safe Git CLI Subprocess Wrapper | Pending | `TASK-058`..`TASK-060` | `US-003`, `US-014` | [US-017](./phase-4-local-git-clone/US-017-safe-git-cli-wrapper/US-017-safe-git-cli-wrapper.md) |
| `US-018` | Storage Mode Preflight & Activation State Machine | Pending | `TASK-061`..`TASK-063` | `US-006`, `US-014`, `US-017` | [US-018](./phase-4-local-git-clone/US-018-storage-preflight-and-mode-state-machine/US-018-storage-preflight-and-mode-state-machine.md) |
| `US-019` | Local-Git CRUD Provider, Sync Coordinator & Shutdown Drain | Pending | `TASK-064`..`TASK-066` | `US-016`, `US-017`, `US-018` | [US-019](./phase-4-local-git-clone/US-019-local-git-crud-sync-and-shutdown/US-019-local-git-crud-sync-and-shutdown.md) |
