# TASK-106: Implement `BlockList` CIDR Matcher & `.gitdb/security-network.json`

- **Status:** Pending
- **User Story:** [US-032](./US-032-ip-whitelisting-and-network-access.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `US-019`
- **Target Files:** `packages/core/src/storage/repo-files.ts`, `apps/server/src/auth/network-acl.ts`, `apps/server/tests/`

---

## Objective
Validate, store, and compile IPv4/IPv6 CIDR access rules cleanly using built-in `node:net` `BlockList` with TTL expiry support.

## Detailed Implementation Steps
1. Add `CONTROL_PLANE_PATHS.SECURITY_NETWORK = '.gitdb/security-network.json'` (`RepoNetworkSecurityFile`: `{ version: 1, mode: 'allow-all' | 'allowlist', trustedProxyCidrs: string[], rules: IpAllowRule[] }`) with safe defaults (`mode: 'allowlist'`, localhost `127.0.0.1/32` + `::1/128`, or explicit documented local dev onboarding).
2. Implement `NetworkAclService` using `net.BlockList` + `net.isIP()`:
   - Normalize `::ffff:x.x.x.x` IPv4-mapped IPv6 addresses to IPv4 consistently.
   - Support `/0`..`/32` IPv4 and `/0`..`/128` IPv6 CIDR validation cleanly (`ValidationError` on invalid CIDR).
   - Skip disabled or expired (`expiresAt <= now`) rules cleanly.

## Test Plan
- Unit tests in `apps/server/tests/`: IPv4 & IPv6 exact/subnet match, `::ffff:127.0.0.1` normalization, expired TTL rule exclusion, invalid CIDR rejection, and `scope` isolation (`data-api` vs `admin-ui` vs `all`).
