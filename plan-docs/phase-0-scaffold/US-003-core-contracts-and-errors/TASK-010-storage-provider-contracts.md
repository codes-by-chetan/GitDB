# TASK-010: Define `StorageProvider` & Provider Result Contracts

- **Status:** Pending
- **User Story:** [US-003](./US-003-core-contracts-and-errors.md)
- **Phase:** Phase 0 — Scaffold
- **Blocked By:** `US-001`
- **Target Files:** `packages/core/src/storage/provider.ts`, `packages/core/src/storage/index.ts`

---

## Objective
Create the canonical framework-independent `StorageProvider` TypeScript contracts matching Section 6 of the specification.

## Detailed Implementation Steps
1. Define `Revision = string`, `WritePrecondition` (`{ kind: 'absent' } | { kind: 'revision'; revision: string }`), `CommitResult` (`{ revision: string; commitSha?: string; treeSha?: string }`), and `DeleteResult` (`{ commitSha?: string; treeSha?: string }`).
2. Define `StoredDocument` (`{ id: string; path: string; revision: Revision; observedCommitSha?: string; value: Record<string, unknown> }`).
3. Define `StorageProvider` interface:
   - `getDocument(path: string): Promise<StoredDocument | null>`
   - `putDocument(path: string, value: Record<string, unknown>, precondition: WritePrecondition, options?: { commitMessage?: string }): Promise<CommitResult>`
   - `deleteDocument(path: string, expectedRevision: string, options?: { commitMessage?: string }): Promise<DeleteResult>`
   - `listPaths(prefix: string, cursor?: string, limit?: number): Promise<{ paths: string[]; nextCursor?: string }>`
   - `getRepositoryHead(): Promise<{ commitSha: string; treeSha: string }>`
   - `health(): Promise<{ ok: boolean; details?: Record<string, unknown> }>`
4. Add control-plane raw file helpers (or a companion `ControlPlaneRepoProvider` interface for `.gitdb/*` reads/writes/repository inspection) so `.gitdb/config.json`, `settings.json`, `auth.json`, `secrets.enc.json`, and `schemas/*.json` go through the same repository commit coordinator cleanly.
5. Define `StorageMode = 'github-api' | 'local-git'` and `EngineLifecycleState = 'booting' | 'awaiting-github-setup' | 'ready' | 'degraded' | 'draining'`.

## Verification
- Type-check all exports across `@gitdb/core` with strict TypeScript enabled.
