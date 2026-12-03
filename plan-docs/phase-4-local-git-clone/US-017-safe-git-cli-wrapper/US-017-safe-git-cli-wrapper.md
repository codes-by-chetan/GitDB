# US-017: Safe Git CLI Subprocess Wrapper

- **Status:** Pending
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`, v1.x)
- **Priority:** Medium (Wave 6 — Track B)
- **Blocked By:** `US-003`, `US-014`
- **Unblocks:** `US-018`, `US-019`
- **Parallelizable With:** `US-016`
- **Package:** `packages/provider-local-git` (`@gitdb/provider-local-git`)

---

## User Story

> **As the** Local Git Clone storage engine,  
> **I want** a strictly hardened Git CLI subprocess runner that avoids shell injection, never leaks PATs in CLI arguments or remote URLs, prevents SSRF/symlink/hook exploits, and honors `MemoryPlanner` Git pack limits,  
> **So that** GitDB can safely operate a local working clone inside constrained containers or VMs.

---

## Context & Spec Traceability
- [Section 13.1 — Prerequisites](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L509-L517)
- [Section 13.5 — Safe Git CLI execution](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L547-L549)
- [Section 16 — Security requirements](../../../docs/GITDB_PROJECT_SPECIFICATION.md#L643)

---

## Acceptance Criteria
1. All Git invocations use `child_process.spawn` / `execFile` with explicit `string[]` arguments and `shell: false`; `GIT_TERMINAL_PROMPT=0` is always set.
2. PATs NEVER appear in CLI args, remote URLs (`.git/config`), process listings, or sanitized logs—ephemeral `GIT_ASKPASS` helper (or short-lived credential socket/script cleaned immediately in `finally`) handles auth cleanly.
3. Validates GitHub HTTPS clone URLs strictly (SSRF protection), disables untrusted local repo hooks/symlinks (`core.hooksPath=/dev/null` or disabled, `core.symlinks=false`), and rejects directory traversal outside the managed workspace root.
4. Passes memory-bounded Git config flags (`pack.windowMemory`, `pack.packSizeLimit`, `core.deltaBaseCacheLimit`) computed by `MemoryPlanner` whenever running under constrained/capped RAM limits.

---

## Tasks
| Task ID | Title | Status | Target Files | Link |
|---|---|---|---|---|
| `TASK-058` | Implement `spawn`/`execFile` Git runner with timeouts and buffer caps | Pending | `packages/provider-local-git/src/git-runner.ts` | [TASK-058](./TASK-058-git-cli-spawn-runner.md) |
| `TASK-059` | Implement askpass credential injection, SSRF, and path/hook security | Pending | `packages/provider-local-git/src/git-security.ts` | [TASK-059](./TASK-059-askpass-ssrf-and-path-security.md) |
| `TASK-060` | Integrate MemoryPlanner pack memory flags and wrapper tests | Pending | `packages/provider-local-git/tests/git-runner.test.ts` | [TASK-060](./TASK-060-git-pack-memory-flags-and-tests.md) |
