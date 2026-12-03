# TASK-059: Implement Askpass Credential Injection, SSRF & Path Security

- **Status:** Pending
- **User Story:** [US-017](./US-017-safe-git-cli-wrapper.md)
- **Phase:** Phase 4 — Optional Local Git Clone (`local-git`)
- **Blocked By:** `TASK-058`
- **Target Files:** `packages/provider-local-git/src/git-security.ts`

---

## Objective
Inject GitHub credentials securely without putting PATs in CLI arguments or `.git/config`, and harden working clone paths against SSRF, symlink escapes, and untrusted Git hooks.

## Detailed Implementation Steps
1. **SSRF & URL validation:** Only allow `https://github.com/<owner>/<repo>.git` matching strict owner/repo allowlist; reject `file://`, `ssh://`, `http://`, embedded `user:pass@`, or private IP targets.
2. **Credential Injection:** Pass PAT via a transient cross-platform `GIT_ASKPASS` helper (POSIX `#!/bin/sh` with `0o700` on Linux/macOS; Node/cmd wrapper on `win32`) reading a single-use env token and deleted immediately in `finally`, leaving remote URL in `.git/config` completely token-free!
3. **Repo hardening config flags:** Always pass `-c core.symlinks=false`, `-c core.hooksPath=<empty-non-exec-temp-dir>` (cross-platform replacement for `/dev/null`), `-c protocol.file.allow=never`.
4. **Path confinement:** Verify every resolved file path under working clone using `fs.realpath` / relative path checks (no `..` escape, no symlink traversal).
