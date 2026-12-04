# TASK-110: Upgrade Admin Explorer to Databases, Schemas v2, Indexes & Relations UI

- **Status:** Pending
- **User Story:** [US-033](./US-033-admin-ui-loading-ux-and-v1-gate.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `US-026`, `US-028`, `TASK-109`
- **Target Files:** `apps/admin/src/pages/CollectionsPage.tsx`, `apps/admin/src/api/client.ts`, `apps/admin/src/App.tsx`

---

## Objective
Give GitDB Studio a MongoDB Atlas/Compass-like explorer supporting Databases, Schema v2 rules, Unique/Secondary Index rebuilds, and Relation inspection.

## Detailed Implementation Steps
1. Add Database switcher & "Create Database" workflow at top of Explorer (`GET/POST /admin/databases`), showing database `schemaMode` (`Strict` vs `Flex`) badge.
2. Add tabs inside selected collection view:
   - **Documents & Filter:** Search by `_id`, unique lookup shortcut, OR bounded Mongo filter JSON (`POST .../find`) + inline populated `ref` preview chips!
   - **Schema v2 & Audit:** Schema JSON editor with `validate` audit button (`POST .../validate`) highlighting legacy non-conforming documents cleanly.
   - **Indexes & Constraints:** Table of unique/compound/secondary indexes, dry-run duplicate checker, and "Rebuild Indexes" action with progress spinner.
   - **Relations:** Visual incoming/outgoing `ref` edges (`onDelete: restrict | cascade | setNull`) cleanly read from collection schemas.

## Test Plan
- Vite build + UI integration tests for DB switching, Schema v2 save, index dry-run/rebuild feedback, and relation edge display.
