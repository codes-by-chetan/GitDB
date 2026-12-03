# US-006: Auth, Encryption & Cold-Start Repo Hydration

- **Status:** Pending
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Priority:** Critical (Wave 3)
- **Blocked By:** `US-002`, `US-003`, `US-004`, `US-005`
- **Unblocks:** `US-007`, `US-009`, `US-018`
- **Parallelizable With:** `US-012`, `US-015`
- **App / Modules:** `apps/server/src/auth/`, `apps/server/src/config/`

---

## User Story

> **As a** GitDB operator deploying on ephemeral or persistent hosts,  
> **I want** GitHub PAT resolution from env vars or Admin setup, private-repo verification, repo-backed hydration of `.gitdb/` configs/schemas/credentials/secrets, and scoped API key authentication,  
> **So that** server configuration and access credentials survive ephemeral restarts without an external database and without committing raw secrets to Git.

---

## Context & Spec Traceability
- [Section 3.1 — Startup & Repository Hydration Flow](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L94-L105)
- [Section 5.4 — Repository config and state persistence](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L242-L267)
- [Section 15.1 — First-run / Cold-start setup](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L572)
- [Section 16 — Security requirements](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L629-L645)

---

## Acceptance Criteria
1. AES-256-GCM encryption/decryption (`GITDB_ENCRYPTION_KEY`) and strong one-way hashing (`scrypt` / Argon2id) for admin passwords and API keys work deterministically with constant-time comparison.
2. On boot, server reads `GITDB_GITHUB_PAT` (and optional `GITDB_GITHUB_REPO` / `GITDB_GITHUB_BRANCH`); if missing, enters `awaiting-github-setup` without crashing and accepts PAT via authenticated Admin setup.
3. Selecting or creating a repository **must verify `private === true`** before committing `.gitdb/auth.json` or `.gitdb/secrets.enc.json`; public repositories are rejected for credential storage.
4. Once repo is selected, server loads existing `.gitdb/config.json`, `settings.json`, `schemas/*.json`, `auth.json`, and `secrets.enc.json` (or initializes defaults if fresh) and transitions to `ready`.
5. First-run Admin setup is gated by `GITDB_ADMIN_PASSWORD_HASH` or single-use `GITDB_BOOTSTRAP_TOKEN` (generated/printed to stdout only if unconfigured); sessions use `HttpOnly` cookies + CSRF protection; application API keys support scopes, collection permissions, rotation, and revocation.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-019` | Implement AES-256-GCM crypto and password/API-key hashing | Pending | `apps/server/src/auth/crypto.ts` | [TASK-019](./TASK-019-crypto-and-credential-hashing.md) |
| `TASK-020` | Implement PAT resolution and optional encrypted host cache | Pending | `apps/server/src/config/pat-store.ts` | [TASK-020](./TASK-020-pat-resolution-and-host-cache.md) |
| `TASK-021` | Implement private-repo guard and `.gitdb/` repo hydration | Pending | `apps/server/src/config/repo-hydrator.ts` | [TASK-021](./TASK-021-private-repo-guard-and-hydration.md) |
| `TASK-022` | Implement admin bootstrap/sessions, CSRF, and API key auth | Pending | `apps/server/src/auth/session.ts`, `apps/server/src/auth/api-keys.ts` | [TASK-022](./TASK-022-admin-session-csrf-and-api-key-auth.md) |
