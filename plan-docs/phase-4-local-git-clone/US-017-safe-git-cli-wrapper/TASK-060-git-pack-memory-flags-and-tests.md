# TASK-060: Integrate `MemoryPlanner` Git Pack Limits & Wrapper Security Tests

- **Status:** Pending
- **User Story:** [US-017](./US-017-safe-git-cli-wrapper.md)
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`)
- **Blocked By:** `TASK-058`, `TASK-059`, `US-014`
- **Target Files:** `packages/provider-local-git/src/git-runner.ts`, `packages/provider-local-git/tests/git-runner.test.ts`

---

## Objective
Bind `MemoryPlanner` child-process budgets into Git CLI invocations and thoroughly test command injection, SSRF, symlink defense, and credential redaction.

## Detailed Implementation Steps
1. Read `MemoryPlanner.getGitCliFlags()` and prepend `-c pack.windowMemory=<val>`, `-c pack.packSizeLimit=<val>`, `-c core.deltaBaseCacheLimit=<val>`, and `-c pack.threads=1` (in constrained mode) during `clone`/`fetch`/`repack` commands.
2. Check RSS Watchdog `canSpawnGitProcess()` before heavy network/pack Git runs; defer cleanly with retryable error if critical memory pressure is active.
3. Write unit/integration tests using real local bare repos:
   - Command injection payload in branch/commit message/path cannot execute shell commands (`shell: false`).
   - `.git/config` contains zero PAT characters after clone/fetch/push.
   - SSRF URLs (`file:///etc/passwd`, `http://169.254.169.254/...`, `https://user:pat@github.com/...`) rejected upfront.
   - Symlink file inside repo cannot read outside clone root.
