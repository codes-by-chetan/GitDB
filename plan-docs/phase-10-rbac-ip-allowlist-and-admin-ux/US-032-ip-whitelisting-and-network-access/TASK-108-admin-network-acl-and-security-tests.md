# TASK-108: Add Admin Network Access Endpoints & IP Allowlist Security Tests

- **Status:** Pending
- **User Story:** [US-032](./US-032-ip-whitelisting-and-network-access.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `TASK-107`
- **Target Files:** `apps/server/src/routes/admin-security.ts`, `tests/security/network-acl.test.ts`

---

## Objective
Provide Admin UI endpoints to inspect caller IP, manage CIDR allowlist & trusted proxy rules safely, and verify full security coverage.

## Detailed Implementation Steps
1. Add endpoints in `apps/server/src/routes/admin-security.ts`:
   - `GET /admin/security/network` -> returns current rules, enforcement mode, `trustedProxyCidrs`, and `detectedClientIp`.
   - `POST /admin/security/network/rules`, `PATCH /admin/security/network/rules/:id`, `DELETE /admin/security/network/rules/:id` (CSRF required, rejects edits that would immediately block the currently connected Admin session unless `confirmSelfLockout: true`!).
   - `PUT /admin/security/network/settings` -> toggle `'allow-all'` vs `'allowlist'` and update `trustedProxyCidrs`.
2. Add security suite (`tests/security/network-acl.test.ts`) testing cold-start repo hydration of `.gitdb/security-network.json`, self-lockout protection warning, CIDR edge cases, and TTL rule expiry.

## Test Plan
- Run `tests/security/network-acl.test.ts` and full server security tests (`0` failures).
