# US-032: IP Whitelisting & Network Access Control Lists (CIDR)

- **Status:** Pending
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Priority:** High (Wave 9 — Track C)
- **Blocked By:** `US-019`
- **Unblocks:** `US-033`
- **Parallelizable With:** `US-022`, `US-023`
- **Packages / Apps:** `packages/core`, `apps/server`, `tests/security`

---

## User Story

> **As a** database administrator securing my GitDB deployment like MongoDB Atlas,  
> **I want** CIDR-based IP Whitelisting with temporary expiration rules, proxy trust controls, and separate Admin vs. Data API scopes,  
> **So that** unauthorized external IPs are blocked at the Fastify edge before ever reaching auth, query, or storage layers.

---

## Context & Design Notes
- Uses Node.js built-in `node:net` `BlockList` (zero external dependencies) supporting IPv4 & IPv6 single IPs (`/32`, `/128`), CIDR subnets (`10.0.0.0/8`), normalized IPv4-mapped IPv6 (`::ffff:127.0.0.1`), and optional `expiresAt` temporary access entries.
- **Anti-spoof safety:** Never trust `X-Forwarded-For` headers unconditionally! Only derive client IP from proxy headers when the direct socket peer matches explicitly configured `trustedProxyCidrs`.
- **Anti-lockout safety:** Fresh deployments allow `127.0.0.1/32` & `::1/128` (or explicit permissive local mode until configured), warn if removing the admin's own active IP, and provide an explicit host-side escape hatch `GITDB_DISABLE_IP_ALLOWLIST=1` documented for emergencies.

---

## Acceptance Criteria
1. `.gitdb/security-network.json` persists IP Access List rules (`id`, `cidr`, `comment`, `scope: 'all' | 'data-api' | 'admin-ui'`, `enabled`, `expiresAt?`, `createdAt`) and `trustedProxyCidrs` across restarts.
2. Fastify `onRequest` hook rejects non-allowlisted IPs cleanly with HTTP `403 IP_NOT_ALLOWLISTED` (keeping `/health/live` optionally configurable/safe for container health probes from localhost/Docker bridge).
3. Spoofed `X-Forwarded-For` headers are ignored unless socket peer is in `trustedProxyCidrs`.
4. Admin endpoints (`/admin/security/network`) allow adding (including auto-detected caller IP helper), toggling, expiring, and deleting CIDR rules cleanly.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-106` | Implement `node:net` `BlockList` CIDR matcher & `.gitdb/security-network.json` schema | Pending | `packages/core/src/storage/repo-files.ts`, `apps/server/src/auth/network-acl.ts` | [TASK-106](./TASK-106-cidr-allowlist-engine-and-storage.md) |
| `TASK-107` | Wire Fastify `onRequest` IP allowlist & anti-spoof proxy resolver | Pending | `apps/server/src/middleware/network-guard.ts`, `app.ts` | [TASK-107](./TASK-107-fastify-ip-allowlist-middleware.md) |
| `TASK-108` | Add Admin Network Access endpoints & IP/spoof security tests | Pending | `apps/server/src/routes/admin-security.ts`, `tests/security/` | [TASK-108](./TASK-108-admin-network-acl-and-security-tests.md) |
