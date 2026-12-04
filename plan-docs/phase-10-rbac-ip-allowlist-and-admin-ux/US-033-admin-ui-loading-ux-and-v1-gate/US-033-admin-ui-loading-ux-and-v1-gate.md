# US-033: Admin Studio Loading UX, Management Panels & Pre-V1 Gate

- **Status:** In Progress
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Priority:** Critical (Wave 13 — Track B — Pre-V1 Release Gate)
- **Blocked By:** `US-026`, `US-028`, `US-030`, `US-031`, `US-032`
- **Unblocks:** V1 Public Release Readiness
- **Parallelizable With:** `TASK-109`..`111` UI work can run cleanly in parallel with `US-030`
- **Packages / Apps:** `apps/admin`, `apps/server`, `tests/`, `docs/`

---

## User Story

> **As a** GitDB operator using GitDB Studio locally before publishing v1,  
> **I want** responsive loading spinners/skeletons across every Admin page (clearing old data immediately on collection/database/tab switches), full UI management for Databases, Indexes, Relations, DB Users/Roles, and IP Whitelisting, and a complete Pre-V1 stability verification gate,  
> **So that** the Control Plane feels fast, trustworthy, and production-stable before tagging v1.

---

## Context & Design Notes
- **Reported UI Issue:** Pages such as `CollectionsPage` and `OverviewPage` currently lack loading indicators and leave stale data on screen while async fetches are in flight (for example, switching from collection `A` to `B` keeps showing `A`'s documents until `B` finishes loading, and rapid clicks can race out-of-order responses).
- Adding shared request sequence / `AbortController` hooks plus `LoadingSpinner` / `SkeletonList` overlays fixes stale renders across every Admin page uniformly.

---

## Acceptance Criteria
1. Every Admin page clears or blanks stale scope data immediately on database/collection/tab transition, aborts/ignores superseded out-of-order responses, and displays clear loading spinners/skeletons and busy button states.
2. Admin Studio manages Databases, Collections, Schema v2 editors, Unique/Secondary Index status & rebuilds, `ref` relations, Database Users & Roles, and CIDR IP Whitelists cleanly.
3. Automated Admin UI state/loading tests verify stale rows never linger while pending fetches are active and error banners render cleanly.
4. Pre-V1 Stability & Release Gate (`TASK-113`) passes end-to-end across `github-api` and `local-git` modes within the 512 MB constrained memory envelope.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-109` | Eliminate stale renders & add loading spinners/skeletons across all Admin pages | Done | `apps/admin/src/components/`, `apps/admin/src/pages/*`, `styles.css` | [TASK-109](./TASK-109-admin-ui-loading-spinners-and-stale-fix.md) |
| `TASK-110` | Upgrade Admin Explorer to Databases, Schemas v2, Indexes & Relations Studio | Pending | `apps/admin/src/pages/CollectionsPage.tsx`, `apps/admin/src/api/` | [TASK-110](./TASK-110-admin-databases-indexes-relations-ui.md) |
| `TASK-111` | Build Admin Security Access Center UI (DB Users, Roles & IP Allowlist) | Pending | `apps/admin/src/pages/SecurityUsersPage.tsx`, `NetworkAccessPage.tsx` | [TASK-111](./TASK-111-admin-security-users-and-ip-ui.md) |
| `TASK-112` | Write Admin UI loading/stale-data & security management tests | Pending | `apps/admin/tests/`, `tests/` | [TASK-112](./TASK-112-admin-ui-loading-and-security-tests.md) |
| `TASK-113` | Execute Pre-V1 Local-Soak & Final V1 Release Acceptance Gate | Pending | `tests/`, `docs/OPERATIONS.md`, `docs/GITDB_PROJECT_SPECIFICATION.md` | [TASK-113](./TASK-113-pre-v1-local-soak-and-release-gate.md) |
