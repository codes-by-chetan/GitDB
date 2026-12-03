# TASK-032: Implement Admin Collections, Schema & API Key Routes

- **Status:** Pending
- **User Story:** [US-009](./US-009-admin-control-plane-api.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `TASK-031`
- **Target Files:** `apps/server/src/routes/admin-collections.ts`, `apps/server/src/routes/admin-keys.ts`

---

## Objective
Enable the Admin UI to create collections, manage server-enforced collection schemas persisted in `.gitdb/schemas/<collection>.json`, browse/edit documents, and manage scoped application API keys.

## Detailed Implementation Steps
1. **`POST /admin/collections`** & **`PUT /admin/collections/:collection/schema`**:
   - Validates collection name & `Schema.fromJSON()` definition, commits `.gitdb/schemas/<collection>.json` through `RepoCommitCoordinator`, and updates live `SchemaRegistry`.
2. **Admin document inspector routes** (`/admin/collections/:collection/documents...`):
   - Delegates through `GitDBEngine` (not bypassing locks/revision preconditions) so admin UI edits handle `409`/`412` conflicts safely.
3. **API Keys (`/admin/api-keys`):**
   - `GET /admin/api-keys` (lists metadata: `id`, `name`, `prefix`, `scopes`, `collections`, `createdAt`, `revokedAt` — never hashes or secrets).
   - `POST /admin/api-keys` (returns plaintext key **once** in response body; stores only hash in `.gitdb/auth.json` via coordinator).
   - `POST /admin/api-keys/:id/rotate` & `POST /admin/api-keys/:id/revoke`.

## Test Plan
- Verify created API key works immediately on `/api/v1/*`, disappears from raw listings, and stops working immediately upon revocation.
- Verify schema update enforces new rules on subsequent `/api/v1/*` creates.
