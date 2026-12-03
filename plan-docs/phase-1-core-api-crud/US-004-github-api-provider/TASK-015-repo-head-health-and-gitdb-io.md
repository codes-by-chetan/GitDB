# TASK-015: Implement HEAD/Health, Repo Management & `.gitdb/*` Control-Plane I/O

- **Status:** Pending
- **User Story:** [US-004](./US-004-github-api-provider.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `TASK-012`, `TASK-013`
- **Target Files:** `packages/provider-github/src/control-plane.ts`, `packages/provider-github/src/index.ts`, `packages/provider-github/tests/control-plane.test.ts`

---

## Objective
Implement repository head lookup, PAT/repo health checks, repository listing/creation (enforcing privacy metadata), and `.gitdb/*` file read/write operations.

## Detailed Implementation Steps
1. Implement `getRepositoryHead()`: fetch `GET /repos/{owner}/{repo}/git/ref/heads/{branch}` -> commit object -> return `{ commitSha, treeSha }` (handling empty/newly created repo edge case cleanly).
2. Implement `health()`: verify token validity, repository existence, `private` boolean, default/target branch accessibility, and push permissions (`permissions.push === true`).
3. Implement repository discovery & setup helpers:
   - `listAccessibleRepositories({ page, perPage })`: returns `{ fullName, owner, name, private, defaultBranch, permissions }` (highlighting private status).
   - `createPrivateRepository({ name, description, autoInit: true })`: `POST /user/repos` always forcing `private: true`.
   - `verifyBranch(owner, repo, branch)`: checks branch exists or initializes initial branch/README if empty.
4. Implement `.gitdb/*` control-plane file helpers (`readControlFile(path)`, `writeControlFile(path, json, precondition)`, `listSchemaFiles()`) reusing Contents API SHA preconditions so concurrent config/schema updates never overwrite blindly.

## Test Plan
- Mock empty repo, existing private repo, public repo detection, missing push permission (`403`/permission check), and `.gitdb/config.json` read/write round-trips.
