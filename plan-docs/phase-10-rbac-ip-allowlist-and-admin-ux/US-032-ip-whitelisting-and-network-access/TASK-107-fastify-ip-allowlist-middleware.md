# TASK-107: Wire Fastify `onRequest` IP Allowlist & Anti-Spoof Proxy Resolver

- **Status:** Pending
- **User Story:** [US-032](./US-032-ip-whitelisting-and-network-access.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `TASK-106`
- **Target Files:** `apps/server/src/middleware/network-guard.ts`, `apps/server/src/app.ts`, `apps/server/src/runtime.ts`

---

## Objective
Enforce IP access rules at the Fastify request edge cleanly while preventing `X-Forwarded-For` header spoofing and accidental local health-probe failures.

## Detailed Implementation Steps
1. Implement `resolveClientIp(req, trustedProxyBlockList)`:
   - Always inspect `req.socket.remoteAddress` first.
   - Only walk right-to-left through `X-Forwarded-For` if `req.socket.remoteAddress` matches `trustedProxyBlockList`, stopping at the first untrusted hop.
2. Add Fastify `onRequest` hook:
   - Determine surface (`admin-ui` for `/admin/*`, `data-api` for `/api/v1/*`, skip static SPA/assets or keep configurable for Admin UI protection cleanly while keeping `/health/live` reachable locally for Docker healthcheck!).
   - Allow emergency local bypass when `GITDB_DISABLE_IP_ALLOWLIST=1` is explicitly set (logged as a startup security warning!).
   - Reject blocked IPs with `403 IP_NOT_ALLOWLISTED` and structured security audit log event (`stdout`).

## Test Plan
- Integration tests verifying `X-Forwarded-For: 127.0.0.1` spoof attempt from non-proxy socket is rejected (`403`), trusted proxy header forwarding works accurately, and `GITDB_DISABLE_IP_ALLOWLIST=1` recovery works.
