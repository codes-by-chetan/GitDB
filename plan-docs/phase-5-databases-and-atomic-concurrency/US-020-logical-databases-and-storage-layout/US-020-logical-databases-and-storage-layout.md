# US-020: Logical Database Hierarchy & Storage Layout

- **Status:** Done
- **Phase:** Phase 5 — Logical Databases, Atomic Multi-File Commits & Durable Concurrency
- **Priority:** Critical (Wave 8 — Track A)
- **Blocked By:** `US-019`
- **Unblocks:** `US-023`, `US-024`, `US-025`, `US-031`
- **Parallelizable With:** `US-021`, `US-032`
- **Packages / Apps:** `packages/schema`, `packages/core`, `packages/client`, `apps/server`, `examples/express`

---

## User Story

> **As a** developer using GitDB like MongoDB,  
> **I want** multiple logical databases (`databases/<db>/collections/<collection>`) inside a repository with automatic `'default'` DB backward compatibility,  
> **So that** multiple apps/environments (such as `express_workbench`, `staging`, `analytics`) can isolate collections, schemas, indexes, relations, and user permissions cleanly inside one private repository.

---

## Context & Design Notes
- Storage paths transition cleanly from root `collections/<col>` to `databases/<db>/collections/<col>/<shard>/<id>.json`, with per-database control metadata under `.gitdb/databases/<db>/schemas/*.json` and global database registry `.gitdb/databases.json`.
- Legacy root `collections/` and `.gitdb/schemas/*.json` map cleanly to database `'default'` (or explicit migration script/admin trigger) so existing repositories continue working without data loss.
- Naming rules mirror MongoDB restrictions cleanly (`validateDatabaseName`: lowercase/alphanumeric/`_`/`-`, length 1–63, reserved `admin`, `local`, `config`, `gitdb`).

---

## Acceptance Criteria
1. `@gitdb/schema` validates database names cleanly and derives canonical sharded paths for `(database, collection, id)`.
2. `.gitdb/databases.json` tracks registered databases and optional per-database settings (`schemaMode`, retention/limits), hydrating seamlessly across server restarts.
3. REST API exposes `/api/v1/databases`, `/api/v1/databases/:db/collections`, and `/api/v1/databases/:db/collections/:collection/documents`, while `/api/v1/collections/*` transparently targets `'default'` (or configured default database).
4. `@gitdb/client` exposes `db.useDb(dbName)` / `client.db(dbName)` returning scoped database handles without instantiating separate HTTP clients, and `examples/express` isolates its data into a dedicated database (e.g. `express_workbench`).

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-067` | Add database name validation and `databases/<db>` path derivation in `@gitdb/schema` | Done | `packages/schema/src/paths.ts`, `packages/schema/tests/paths.test.ts` | [TASK-067](./TASK-067-database-path-derivation-and-compat.md) |
| `TASK-068` | Implement `.gitdb/databases.json` registry, engine multi-DB routing & REST/Admin endpoints | Done | `packages/core/src/`, `apps/server/src/routes/` | [TASK-068](./TASK-068-database-registry-and-server-routes.md) |
| `TASK-069` | Add `useDb()` database handles in `@gitdb/client` & switch Express example DB namespace | Done | `packages/client/src/`, `examples/express/src/config/` | [TASK-069](./TASK-069-client-usedb-and-express-migration.md) |
