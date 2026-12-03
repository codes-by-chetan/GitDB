# TASK-014: Implement Trees Listing & Bounded Subtree Fallback

- **Status:** Pending
- **User Story:** [US-004](./US-004-github-api-provider.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-012`
- **Target Files:** `packages/provider-github/src/list-paths.ts`, `packages/provider-github/tests/list-paths.test.ts`

---

## Objective
Implement `listPaths(prefix, cursor, limit)` efficiently for `sha256-prefix-1x2` and `2x2` layouts without exhausting GitHub API quotas or failing silently on truncated Trees responses.

## Detailed Implementation Steps
1. Resolve target subtree SHA for `prefix` (e.g., `collections/users`) from current branch HEAD tree (skipping full repo root walk if collection subtree SHA is cached in `RepositoryState` or traversed in 1–2 hops). Return `{ paths: [] }` cleanly if collection directory does not exist yet.
2. Call `GET /repos/{owner}/{repo}/git/trees/{subtreeSha}?recursive=1`:
   - If `truncated === false`: filter blob paths ending in `.json` matching valid ObjectId filename, sort lexicographically for deterministic cursors, slice `[cursor..cursor+limit]`, and return `{ paths, nextCursor }`.
3. If `truncated === true` (large tree fallback):
   - Traverse child trees iteratively via a deterministic DFS/BFS cursor encoding `(treePathStack / offset)` and enforce a strict `maxApiCallsPerList` budget (e.g. default `25` calls) so one unbounded `list` call cannot drain the hourly GitHub quota.
   - Return `{ paths, nextCursor }` with partial page + next cursor cleanly if `limit` or `maxApiCallsPerList` is reached.

## Test Plan
- Mock non-truncated recursive tree response with pagination across multiple pages.
- Mock `truncated: true` tree response and verify deterministic multi-page subtree traversal and `maxApiCallsPerList` guardrail.
- Verify empty/nonexistent collection returns `{ paths: [] }`.
