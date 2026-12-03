# TASK-036: Build Overview, Collections & API Access Pages

- **Status:** Pending
- **User Story:** [US-010](./US-010-react-admin-dashboard.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `TASK-034`
- **Target Files:** `apps/admin/src/pages/OverviewPage.tsx`, `apps/admin/src/pages/CollectionsPage.tsx`, `apps/admin/src/pages/ApiKeysPage.tsx`

---

## Objective
Implement the core operational screens for server overview, collection/schema/document inspection, and API key management.

## Detailed Implementation Steps
1. **Overview (`OverviewPage.tsx`):** Show lifecycle status, active mode (`github-api` / `local-git`), repo/branch, GitHub rate quota remaining, cache hit rate, effective memory ceiling vs RSS, coordinator queue depth, and sync summary.
2. **Collections (`CollectionsPage.tsx`):**
   - Create collection + JSON schema editor (persisting to `.gitdb/schemas/<collection>.json`).
   - Bounded paginated document list (`limit`/`cursor`), document JSON inspector/editor sending `If-Match` revision and displaying clear conflict merge/reload banner on `409`/`412`, plus delete confirmation.
3. **API Access (`ApiKeysPage.tsx`):**
   - Table of keys (name, prefix, scopes, collection restriction, status).
   - Create/Rotate modal displaying plaintext secret **once** with explicit warning that it cannot be retrieved again, plus instant Revoke action.
