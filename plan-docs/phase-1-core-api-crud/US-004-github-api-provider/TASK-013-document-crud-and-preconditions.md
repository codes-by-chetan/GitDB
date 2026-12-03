# TASK-013: Implement Document CRUD & Strict SHA Preconditions

- **Status:** Pending
- **User Story:** [US-004](./US-004-github-api-provider.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-012`, `US-002`
- **Target Files:** `packages/provider-github/src/provider.ts`, `packages/provider-github/tests/provider-crud.test.ts`

---

## Objective
Implement `getDocument`, `putDocument`, and `deleteDocument` on `GitHubStorageProvider` using the GitHub Contents API (and Blobs API fallback when file size >1 MB if needed) while strictly honoring preconditions.

## Detailed Implementation Steps
1. **`getDocument(path)`:**
   - Call `GET /repos/{owner}/{repo}/contents/{path}?ref={branch}`.
   - Return `null` on `404`.
   - Decode base64 content (or fetch via Git Blobs API `GET /repos/{owner}/{repo}/git/blobs/{sha}` if Contents returns empty content/large-file encoding), parse JSON safely using `@gitdb/schema` prototype-pollution guard, and return `{ id, path, revision: blobSha, value }`.
2. **`putDocument(path, value, precondition)`:**
   - Serialize JSON deterministically (`JSON.stringify(value, null, 2)` or compact — keep consistent) and base64-encode.
   - If `precondition.kind === 'absent'`: omit `sha` on `PUT /repos/{owner}/{repo}/contents/{path}` (GitHub rejects creating over an existing file with `422` when `sha` is omitted!). Map existing-file error to `ConflictError`. Never look up and overwrite blindly.
   - If `precondition.kind === 'revision'`: pass `sha: precondition.revision`. Map `409`/`422` mismatch to `ConflictError`.
   - Extract `content.sha` (new blob revision), `commit.sha` (`commitSha`), and `commit.tree.sha` (`treeSha`) into `CommitResult`.
3. **`deleteDocument(path, expectedRevision)`:**
   - Call `DELETE /repos/{owner}/{repo}/contents/{path}` with `{ message, branch, sha: expectedRevision }`.
   - Map `404` -> `NotFoundError`, `409`/`422` -> `ConflictError`.
   - Return `{ commitSha: res.commit?.sha, treeSha: res.commit?.tree?.sha }`.

## Test Plan
- Verify create-only fails if file already exists (no silent overwrite).
- Verify update/delete send `sha` and throw `ConflictError` on mismatch.
- Verify both `putDocument` and `deleteDocument` propagate `commitSha` and `treeSha`.
