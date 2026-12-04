# TASK-083: Implement Deterministic Unique Key Hashing & Index Blob Layout

- **Status:** Pending
- **User Story:** [US-025](./US-025-unique-and-compound-constraints.md)
- **Phase:** Phase 7 — Unique Constraints, Secondary Indexes & O(1) Lookups
- **Blocked By:** `TASK-082`
- **Target Files:** `packages/core/src/indexes/unique-keys.ts`, `packages/schema/src/paths.ts`, `packages/core/tests/`

---

## Objective
Design collision-free, directory-safe path derivation and JSON blob structure for unique/compound index entries stored inside `.gitdb/`.

## Detailed Implementation Steps
1. Implement canonical key tuple serialization (`canonicalIndexKey(doc, indexDef)`):
   - Handle `sparse`: return `null` (skip index entry) when all/any indexed field is `undefined` or `null` cleanly per Mongo `sparse` semantics (`null` indexed identically when `sparse: false`).
   - Handle `caseInsensitive`: normalize string segments with `.toLowerCase()` when hashing.
   - Hash tuple deterministically via SHA-256 (`keyHash = sha256Hex(canonicalTupleJson)`).
2. Derive deterministic path `.gitdb/databases/<db>/indexes/<collection>/uniq_<indexName>/<keyHash.slice(0,2)}/<keyHash>.json` storing `{ version: 1, indexName, _id, key: redactedOrCanonicalPreview?, updatedAt }` (never logging sensitive tokens; hash verifies exact value on lookup).
3. Ensure traversal guards validate `indexName` cleanly against allowlist `/^[a-z0-9_-]{1,64}$/`.

## Test Plan
- Unit tests covering single, compound, numeric/boolean/string distinct type preservation (`1` vs `"1"` must not collide!), `sparse: true` vs `sparse: false`, `caseInsensitive` equivalence (`Ada@Example.com` == `ada@example.com`), and path layout validation.
