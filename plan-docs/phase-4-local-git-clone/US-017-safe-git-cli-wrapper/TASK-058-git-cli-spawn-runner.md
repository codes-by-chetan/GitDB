# TASK-058: Implement `spawn`/`execFile` Git Runner with Timeouts & Buffer Caps

- **Status:** Pending
- **User Story:** [US-017](./US-017-safe-git-cli-wrapper.md)
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`)
- **Blocked By:** `US-003`
- **Target Files:** `packages/provider-local-git/src/git-runner.ts`

---

## Objective
Create a hardened subprocess wrapper for `git` commands with bounded stdout/stderr buffers, strict timeouts, and sanitized error reporting.

## Detailed Implementation Steps
1. Execute `git` exclusively via `execFile`/`spawn` with `shell: false` and explicit `args: string[]`.
2. Enforce `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C` (for deterministic machine-parseable output), and minimal sanitized environment variables.
3. Enforce bounded stdout/stderr byte capture (rejecting runaway output instead of letting `git` output fill RAM) and command timeouts (`SIGTERM`, then `SIGKILL` grace fallback on hung subprocesses).
4. Implement `checkGitCli(): Promise<{ ok: boolean; version?: string; error?: string }>` running `git --version`.
