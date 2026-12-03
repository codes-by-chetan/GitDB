# TASK-022: Implement Admin Bootstrap, Sessions, CSRF & API Key Auth Middleware

- **Status:** Pending
- **User Story:** [US-006](./US-006-auth-encryption-and-repo-hydration.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-019`, `TASK-021`
- **Target Files:** `apps/server/src/auth/session.ts`, `apps/server/src/auth/api-keys.ts`, `apps/server/src/middleware/auth.ts`, `apps/server/tests/auth.test.ts`

---

## Objective
Secure both the Admin control plane (bootstrap gate, signed/opaque sessions, CSRF, brute-force protection) and the Data API (scoped, revocable GitDB application API keys).

## Detailed Implementation Steps
1. **Admin Bootstrap & Login Gate:**
   - Before `.gitdb/auth.json` is hydrated (cold start): authenticate setup requests against `GITDB_ADMIN_PASSWORD_HASH` (env) OR a single-use `GITDB_BOOTSTRAP_TOKEN` (auto-generated and printed once to stdout if neither env hash nor local auth exists, invalidated as soon as `.gitdb/auth.json` is initialized or hydrated!).
   - After `.gitdb/auth.json` is loaded: verify password against hydrated `admin.passwordHash` (with `GITDB_ADMIN_PASSWORD_HASH` env override acting as break-glass admin recovery if locked out).
2. **Admin Session & CSRF:**
   - Issue `HttpOnly; SameSite=Strict` (plus `Secure` when TLS/HTTPS proxy detected) signed session cookies (HMAC-SHA256 using session secret persisted in `.gitdb/secrets.enc.json` when `GITDB_ENCRYPTION_KEY` is configured, falling back to ephemeral runtime secret) with bounded idle/absolute TTL.
   - Require double-submit or synchronizer CSRF token header (`X-CSRF-Token`) on all state-changing `/admin/*` mutations (`POST`/`PUT`/`PATCH`/`DELETE`).
   - Add per-IP login/bootstrap rate limiting to mitigate brute-force attacks.
3. **Application API Keys (`Bearer <key>` or `X-GitDB-API-Key`):**
   - Look up key ID/prefix from hydrated `.gitdb/auth.json` (in-memory index updated immediately on create/rotate/revoke + repo commit).
   - Reject expired or `revokedAt`-marked keys (`401`).
   - Enforce operation scopes (`documents:read`, `documents:write`, `documents:delete`, `collections:read`) and optional `collections` allowlist per key (`403` on insufficient scope).

## Test Plan
- Test cold-start setup endpoint rejects unauthenticated requests without bootstrap token/admin session.
- Test CSRF token rejection on `POST /admin/*` without matching header.
- Test API key scoping (`read` key rejected `403` on `POST`/`DELETE`, collection-restricted key rejected on other collections, revoked key rejected `401`).
