# US-011: Example Applications & Integration Guides

- **Status:** Pending
- **Phase:** Phase 2 — SDK and Dashboard
- **Priority:** Medium (Wave 5 — Track A)
- **Blocked By:** `US-008`
- **Unblocks:** None (supports developer onboarding & v1 release docs)
- **Parallelizable With:** `US-009`, `US-010`, `US-012`, `US-013`, `US-014`, `US-015`
- **Directories:** `examples/node`, `examples/express`, `examples/nextjs-server`

---

## User Story

> **As a** developer evaluating GitDB,  
> **I want** runnable Node.js, Express, and Next.js server-side example apps using `@gitdb/client`,  
> **So that** I can copy secure backend-only integration patterns (schemas, CRUD, optimistic conflict handling, error mapping) quickly.

---

## Context & Spec Traceability
- [Section 4 — Examples structure](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L152-L155)
- [Section 8 — Client SDK / ODM](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L343-L372)
- [Section 22 — Phase 2](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L760)

---

## Acceptance Criteria
1. All three examples (`examples/node`, `examples/express`, `examples/nextjs-server`) compile/typecheck cleanly against workspace `@gitdb/client`.
2. None embed GitHub PATs or hardcode secrets; all read `GITDB_URL` and `GITDB_API_KEY` from env.
3. Examples demonstrate `Schema`, `create`, `findById`, `updateById` with revision precondition handling, bounded `list`, and safe error responses.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-038` | Build `examples/node` standalone CLI/script example | Pending | `examples/node/*` | [TASK-038](./TASK-038-example-node-script.md) |
| `TASK-039` | Build `examples/express` backend REST integration example | Pending | `examples/express/*` | [TASK-039](./TASK-039-example-express-api.md) |
| `TASK-040` | Build `examples/nextjs-server` server-side integration example | Pending | `examples/nextjs-server/*` | [TASK-040](./TASK-040-example-nextjs-server.md) |
