# TASK-045: Implement `RepositoryState` Tracker & Hierarchical Diff Engine

- **Status:** Pending
- **User Story:** [US-013](./US-013-bounded-metadata-and-change-detection.md)
- **Phase:** Phase 3 — Efficiency & Memory Management
- **Blocked By:** `TASK-044`, `US-004`
- **Target Files:** `packages/core/src/repository-state/tracker.ts`, `packages/provider-github/src/graphql-batch.ts`

---

## Objective
Keep cached documents accurate against external commits by comparing remote HEAD commit/tree/blob SHAs hierarchically without fetching unchanged directories or document bodies.

## Detailed Implementation Steps
1. Track `observedCommitSha`, `observedTreeSha`, `observedAt`, `treeShas` (`BoundedMetadataIndex`), and `blobShas` (`BoundedMetadataIndex`).
2. **`reconcileWithRemote()`:**
   - Fetch `getRepositoryHead()`. If `remote.commitSha === observedCommitSha`, return `{ changed: false }` immediately (zero tree calls!).
   - Compare `remote.treeSha` vs `observedTreeSha`: recursively inspect only directories where `treeSha` differs (skipping unchanged subtrees completely!).
   - Compare leaf `blobSha` against cached `blobShas`; invalidate only modified or deleted paths in `DocumentLRU` and update `BoundedMetadataIndex`.
   - If changed paths include `.gitdb/schemas/*`, `.gitdb/settings.json`, or `.gitdb/auth.json`, invoke the control-plane reload hook so external GitHub edits to schemas, settings, or key state refresh cleanly in memory without restarting.
3. Update `observedCommitSha`/`observedTreeSha` directly from `putDocument` / `deleteDocument` `CommitResult` when GitDB itself performs the commit (and mark mismatch if an unexpected intermediate commit occurred!).
4. Add optional `fetchKnownPathsGraphQL()` helper in `provider-github` (disabled by default, opt-in via settings) for multi-path known-key hydration subject to GitHub GraphQL cost limits.
