# GitDB — Phased Implementation Plan & Dependency Roadmap

> **Source Specification:** [GITDB_PROJECT_SPECIFICATION.md](../docs/GITDB_PROJECT_SPECIFICATION.md)  
> **Workspace Manager:** `pnpm` (`pnpm-workspace.yaml`, `workspace:*` internal links)  
> **Scope:** Phases 0–4 (`US-001`–`US-019` core Done) + Phases 5–10 (`US-020`–`US-033` Pre-V1 Stabilization & MongoDB-Parity)  
> **Updated:** 2026-12-04  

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
├── phase-5-databases-and-atomic-concurrency/
│   ├── US-020-logical-databases-and-storage-layout/
│   ├── US-021-atomic-multifile-git-commits/
│   └── US-022-multikey-locks-idempotency-and-coherence/
├── phase-6-db-validation-and-hooks/
│   ├── US-023-rich-schema-validation-normalization-governance/
│   └── US-024-scoped-schema-sync-and-model-hooks/
├── phase-7-constraints-and-indexes/
│   ├── US-025-unique-and-compound-constraints/
│   └── US-026-secondary-indexes-and-lookups/
├── phase-8-relations-and-populate/
│   ├── US-027-schema-refs-and-referential-integrity/
│   └── US-028-reverse-lookups-and-bounded-populate/
├── phase-9-mongodb-query-and-sdk-parity/
│   ├── US-029-mongo-query-and-update-engine/
│   └── US-030-mongoose-client-sdk-parity/
└── phase-10-rbac-ip-allowlist-and-admin-ux/
    ├── US-031-database-users-and-roles-rbac/
    ├── US-032-ip-whitelisting-and-network-access/
    └── US-033-admin-ui-loading-ux-and-v1-gate/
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

    US020["US-020: Logical Databases & Layout (P5)"]
    US021["US-021: Atomic Multi-File Commits (P5)"]
    US022["US-022: Multi-Key Locks & Idempotency (P5)"]
    US023["US-023: Rich DB Validation & Governance (P6)"]
    US024["US-024: Schema Sync & Model Pre/Post Hooks (P6)"]
    US025["US-025: Unique Constraints & Indexes (P7)"]
    US026["US-026: Secondary Indexes & O(1) Lookups (P7)"]
    US027["US-027: Refs & OnDelete Integrity (P8)"]
    US028["US-028: FindByRef & Bounded Populate (P8)"]
    US029["US-029: Mongo Query & Update Engine (P9)"]
    US030["US-030: Mongoose Client SDK Parity (P9)"]
    US031["US-031: DB Users & Roles RBAC (P10)"]
    US032["US-032: IP Whitelisting & CIDR Lists (P10)"]
    US033["US-033: Admin UI Spinners, Security UI & V1 Gate (P10)"]

    US019 --> US020
    US019 --> US021
    US021 --> US022
    US020 --> US023
    US020 --> US024
    US023 --> US024
    US020 --> US025
    US022 --> US025
    US023 --> US025
    US025 --> US026
    US022 --> US027
    US023 --> US027
    US026 --> US027
    US027 --> US028
    US026 --> US029
    US027 --> US029
    US024 --> US030
    US028 --> US030
    US029 --> US030
    US020 --> US031
    US019 --> US032
    US026 --> US033
    US028 --> US033
    US030 --> US033
    US031 --> US033
    US032 --> US033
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
| **Wave 8 (P5)** | **Track A:** `US-020`<br>**Track B:** `US-021` | `US-019` | Track A: `packages/schema`, `apps/server` DB routing<br>Track B: `provider-github`, `provider-local-git` `applyBatch` |
| **Wave 9 (P5/P6/P10)** | **Track A:** `US-022`<br>**Track B:** `US-023`<br>**Track C:** `US-032` | Track A: `US-021`<br>Track B: `US-020`<br>Track C: `US-019` | Track A: `packages/core/src/concurrency`, `idempotency`<br>Track B: `packages/schema`, validation<br>Track C: `apps/server` IP allowlist |
| **Wave 10 (P6/P7/P10)** | **Track A:** `US-024`<br>**Track B:** `US-025`<br>**Track C:** `US-031` | Track A: `US-020`, `US-023`<br>Track B: `US-020`, `US-022`, `US-023`<br>Track C: `US-020` | Track A: `packages/client` hooks, `schemas:write`<br>Track B: `packages/core/src/indexes`, unique locks<br>Track C: `apps/server/src/auth` DB RBAC |
| **Wave 11 (P7/P8)** | **Track A:** `US-026`<br>**Track B:** `US-027` | Track A: `US-025`<br>Track B: `US-022`, `US-023`, `US-026` | Track A: `packages/core`, lookup endpoints<br>Track B: `packages/core/src/relations`, reverse refs |
| **Wave 12 (P8/P9)** | **Track A:** `US-028`<br>**Track B:** `US-029` | Track A: `US-027`<br>Track B: `US-026`, `US-027` | Track A: `findByRef`, `.populate()`<br>Track B: bounded Mongo query/update engine |
| **Wave 13 (P9/P10)** | **Track A:** `US-030`<br>**Track B:** `US-033` (`TASK-109`..`111` UI) | Track A: `US-024`, `US-028`, `US-029`<br>Track B: `US-026`, `US-028`, `US-031`, `US-032` | Track A: `@gitdb/client`, `examples/express`<br>Track B: `apps/admin`, `TASK-113` Pre-V1 Gate |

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
- **Milestone 4 (End of Phase 4 / Wave 7 — Local Git Clone Core):** Safe Git CLI wrapper, preflight checks, rollback-safe activation state machine, remote-confirmed `local-git` writes, fetch/reconcile sync, and SIGTERM final push.
- **Milestone 5 (End of Phases 5–7 / Wave 11 — Logical DBs, Atomic Commits & Unique Constraints):** Multi-database paths (`databases/<db>`), Git Data API `applyBatch`, Schema v2 normalization & `pre`/`post` hooks, and atomic unique/secondary indexes with `O(1)` lookup.
- **Milestone 6 (End of Phases 8–10 / Wave 13 — Full Pre-V1 Local Stabilization & MongoDB Parity Gate):** Referential integrity (`restrict`/`cascade`/`setNull`), `.populate()`, bounded Mongo query/update operators, `@gitdb/client` Mongoose parity, DB Users/Roles RBAC, CIDR IP whitelisting, Admin Studio loading/UX overhaul, and local-soak V1 readiness gate.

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
| `US-001` | Monorepo Workspace, Tooling & CI Foundation | Done | `TASK-001`..`TASK-004` | None | [US-001](./phase-0-scaffold/US-001-monorepo-workspace-and-ci/US-001-monorepo-workspace-and-ci.md) |
| `US-002` | Shared Schema Package, ID/Path Validation & Security Guards | Done | `TASK-005`..`TASK-008` | `US-001` | [US-002](./phase-0-scaffold/US-002-shared-schema-and-validation/US-002-shared-schema-and-validation.md) |
| `US-003` | Core Domain Errors & StorageProvider Contract | Done | `TASK-009`..`TASK-011` | `US-001` | [US-003](./phase-0-scaffold/US-003-core-contracts-and-errors/US-003-core-contracts-and-errors.md) |

### Phase 1 — Functional API-Backed CRUD & Repo-Hydrated Bootstrap
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-004` | GitHub API Storage Provider | Done | `TASK-012`..`TASK-015` | `US-002`, `US-003` | [US-004](./phase-1-core-api-crud/US-004-github-api-provider/US-004-github-api-provider.md) |
| `US-005` | Concurrency Locks & Single-Repo Commit Coordinator | Done | `TASK-016`..`TASK-018` | `US-003` | [US-005](./phase-1-core-api-crud/US-005-concurrency-and-write-coordinator/US-005-concurrency-and-write-coordinator.md) |
| `US-006` | Auth, Encryption & Cold-Start Repo Hydration | Done | `TASK-019`..`TASK-022` | `US-002`, `US-003`, `US-004`, `US-005` | [US-006](./phase-1-core-api-crud/US-006-auth-encryption-and-repo-hydration/US-006-auth-encryption-and-repo-hydration.md) |
| `US-007` | Fastify REST API, Health Endpoints & OpenAPI | Done | `TASK-023`..`TASK-026` | `US-005`, `US-006` | [US-007](./phase-1-core-api-crud/US-007-fastify-rest-api-and-openapi/US-007-fastify-rest-api-and-openapi.md) |

### Phase 2 — Client SDK, Admin Dashboard & Examples
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-008` | Mongoose-Inspired TypeScript Client SDK | Done | `TASK-027`..`TASK-030` | `US-002`, `US-003`, `US-007` | [US-008](./phase-2-sdk-and-admin/US-008-client-sdk-odm/US-008-client-sdk-odm.md) |
| `US-009` | Admin Control-Plane API Endpoints | Done | `TASK-031`..`TASK-033` | `US-006`, `US-007` | [US-009](./phase-2-sdk-and-admin/US-009-admin-control-plane-api/US-009-admin-control-plane-api.md) |
| `US-010` | React Admin Panel SPA | Done | `TASK-034`..`TASK-037` | `US-009` | [US-010](./phase-2-sdk-and-admin/US-010-react-admin-dashboard/US-010-react-admin-dashboard.md) |
| `US-011` | Example Applications & Integration Guides | Done | `TASK-038`..`TASK-040` | `US-008` | [US-011](./phase-2-sdk-and-admin/US-011-example-applications/US-011-example-applications.md) |

### Phase 3 — Efficiency, Adaptive Memory Management & Operational Safety
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-012` | Buffer-Backed LRU Cache & In-Flight Read Deduplication | Done | `TASK-041`..`TASK-043` | `US-005` | [US-012](./phase-3-efficiency-memory-safety/US-012-buffer-lru-cache-and-dedup/US-012-buffer-lru-cache-and-dedup.md) |
| `US-013` | Bounded Metadata Index & Hierarchical Change Detection | Done | `TASK-044`..`TASK-046` | `US-004`, `US-012` | [US-013](./phase-3-efficiency-memory-safety/US-013-bounded-metadata-and-change-detection/US-013-bounded-metadata-and-change-detection.md) |
| `US-014` | Self-Inspecting Memory Planner, Launcher & RSS Watchdog | Done | `TASK-047`..`TASK-050` | `US-012`, `US-013` | [US-014](./phase-3-efficiency-memory-safety/US-014-adaptive-memory-planner-and-watchdog/US-014-adaptive-memory-planner-and-watchdog.md) |
| `US-015` | GitHub Quota OperationScheduler & Backpressure | Done | `TASK-051`..`TASK-053` | `US-004`, `US-005` | [US-015](./phase-3-efficiency-memory-safety/US-015-github-quota-scheduler/US-015-github-quota-scheduler.md) |
| `US-016` | Observability, Graceful Shutdown, Docker & V1 Verification | Done | `TASK-054`..`TASK-057` | `US-007`, `US-009`, `US-010`, `US-014`, `US-015` | [US-016](./phase-3-efficiency-memory-safety/US-016-observability-shutdown-docker-verification/US-016-observability-shutdown-docker-verification.md) |

### Phase 4 — Optional Local Git Clone (`local-git`, v1.x)
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-017` | Safe Git CLI Subprocess Wrapper | Done | `TASK-058`..`TASK-060` | `US-003`, `US-014` | [US-017](./phase-4-local-git-clone/US-017-safe-git-cli-wrapper/US-017-safe-git-cli-wrapper.md) |
| `US-018` | Storage Mode Preflight & Activation State Machine | Done | `TASK-061`..`TASK-063` | `US-006`, `US-014`, `US-017` | [US-018](./phase-4-local-git-clone/US-018-storage-preflight-and-mode-state-machine/US-018-storage-preflight-and-mode-state-machine.md) |
| `US-019` | Local-Git CRUD Provider, Sync Coordinator & Shutdown Drain | Done | `TASK-064`..`TASK-066` | `US-016`, `US-017`, `US-018` | [US-019](./phase-4-local-git-clone/US-019-local-git-crud-sync-and-shutdown/US-019-local-git-crud-sync-and-shutdown.md) |

### Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-020` | Logical Database Hierarchy & Storage Layout | Done | `TASK-067`..`TASK-069` | `US-019` | [US-020](./phase-5-databases-and-atomic-concurrency/US-020-logical-databases-and-storage-layout/US-020-logical-databases-and-storage-layout.md) |
| `US-021` | Atomic Multi-File Git Commits (`github-api` & `local-git`) | Done | `TASK-070`..`TASK-072` | `US-019` | [US-021](./phase-5-databases-and-atomic-concurrency/US-021-atomic-multifile-git-commits/US-021-atomic-multifile-git-commits.md) |
| `US-022` | Cross-Document Locking, Durable Idempotency & Coherence | Pending | `TASK-073`..`TASK-075` | `US-021` | [US-022](./phase-5-databases-and-atomic-concurrency/US-022-multikey-locks-idempotency-and-coherence/US-022-multikey-locks-idempotency-and-coherence.md) |

### Phase 6 — DB-Level Validation v2, Normalization & Model Lifecycle Hooks
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-023` | Rich Schema Validators, Normalization, Immutability & Governance | Pending | `TASK-076`..`TASK-078` | `US-020` | [US-023](./phase-6-db-validation-and-hooks/US-023-rich-schema-validation-normalization-governance/US-023-rich-schema-validation-normalization-governance.md) |
| `US-024` | Scoped Schema Sync (`schemas:write`) & Model `pre`/`post` Hooks | Pending | `TASK-079`..`TASK-081` | `US-020`, `US-023` | [US-024](./phase-6-db-validation-and-hooks/US-024-scoped-schema-sync-and-model-hooks/US-024-scoped-schema-sync-and-model-hooks.md) |

### Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-025` | Single-Field, Compound & Sparse Unique Constraints | Pending | `TASK-082`..`TASK-085` | `US-020`, `US-022`, `US-023` | [US-025](./phase-7-constraints-and-indexes/US-025-unique-and-compound-constraints/US-025-unique-and-compound-constraints.md) |
| `US-026` | Secondary Indexes & O(1) Lookup Endpoints | Pending | `TASK-086`..`TASK-088` | `US-025` | [US-026](./phase-7-constraints-and-indexes/US-026-secondary-indexes-and-lookups/US-026-secondary-indexes-and-lookups.md) |

### Phase 8 — Relations, Referential Integrity & Bounded Hydration
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-027` | Schema References (`ref`), Existence Checks & Atomic `onDelete` | Pending | `TASK-089`..`TASK-092` | `US-022`, `US-023`, `US-026` | [US-027](./phase-8-relations-and-populate/US-027-schema-refs-and-referential-integrity/US-027-schema-refs-and-referential-integrity.md) |
| `US-028` | Indexed Child Lookups (`findByRef`) & Single-Hop `.populate()` | Pending | `TASK-093`..`TASK-095` | `US-027` | [US-028](./phase-8-relations-and-populate/US-028-reverse-lookups-and-bounded-populate/US-028-reverse-lookups-and-bounded-populate.md) |

### Phase 9 — MongoDB Query, Update & Client SDK Parity
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-029` | Bounded MongoDB Query Filter, Projection, Sort & Update Engine | Pending | `TASK-096`..`TASK-099` | `US-026`, `US-027` | [US-029](./phase-9-mongodb-query-and-sdk-parity/US-029-mongo-query-and-update-engine/US-029-mongo-query-and-update-engine.md) |
| `US-030` | Mongoose-Style `@gitdb/client` QueryBuilder & Model Parity | Pending | `TASK-100`..`TASK-102` | `US-024`, `US-028`, `US-029` | [US-030](./phase-9-mongodb-query-and-sdk-parity/US-030-mongoose-client-sdk-parity/US-030-mongoose-client-sdk-parity.md) |

### Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
| Story | Title | Status | Tasks | Dependencies | Link |
|---|---|---|---|---|---|
| `US-031` | Database Users & Fine-Grained Role-Based Access Control | Pending | `TASK-103`..`TASK-105` | `US-020` | [US-031](./phase-10-rbac-ip-allowlist-and-admin-ux/US-031-database-users-and-roles-rbac/US-031-database-users-and-roles-rbac.md) |
| `US-032` | IP Whitelisting & Network Access Control Lists (CIDR) | Pending | `TASK-106`..`TASK-108` | `US-019` | [US-032](./phase-10-rbac-ip-allowlist-and-admin-ux/US-032-ip-whitelisting-and-network-access/US-032-ip-whitelisting-and-network-access.md) |
| `US-033` | Admin Studio Loading UX, Management Panels & Pre-V1 Gate | In Progress | `TASK-109`..`TASK-113` | `US-026`, `US-028`, `US-030`, `US-031`, `US-032` | [US-033](./phase-10-rbac-ip-allowlist-and-admin-ux/US-033-admin-ui-loading-ux-and-v1-gate/US-033-admin-ui-loading-ux-and-v1-gate.md) |
