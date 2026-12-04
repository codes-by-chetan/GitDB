import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  ConflictError,
  NotFoundError,
  ProviderError,
  ServiceUnavailableError,
  validateBatchOperations,
  type BatchCommitOptions,
  type BatchCommitResult,
  type CommitBatchOperation,
  type CommitResult,
  type ControlPlaneFile,
  type ControlPlaneRepoProvider,
  type CreateRepositoryInput,
  type DeleteResult,
  type ListPathsResult,
  type ProviderHealth,
  type RepositoryHead,
  type RepositorySummary,
  type RepositoryTreeResult,
  type StorageProvider,
  type StoredDocument,
  type TreeInspectionProvider,
  type WriteOperationOptions,
  type WritePrecondition,
} from '@gitdb/core';
import { GitHubRestClient, GitHubStorageProvider } from '@gitdb/provider-github';
import { isValidObjectId, OBJECT_ID_REGEX, sanitizePayload } from '@gitdb/schema';
import type { GitCliRunner } from './git-runner.js';
import { resolveSafeRepoPath, validateGitHubCloneUrl } from './git-security.js';

export interface LocalGitProviderOptions {
  repoRoot: string;
  owner: string;
  repo: string;
  branch: string;
  runner: GitCliRunner;
  getPat: () => string | undefined;
  gitAuthorName?: string | undefined;
  gitAuthorEmail?: string | undefined;
  allowLocalFileProtocol?: boolean | undefined;
  githubApiBaseUrl?: string | undefined;
  allowInsecureLocalhostTest?: boolean | undefined;
  fetchFn?: typeof fetch | undefined;
}

function normalizeRelPath(relPath: string): string {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!clean || clean.includes('..') || clean.startsWith('.git/') || clean === '.git') {
    throw new ProviderError(`Disallowed repository path "${relPath}".`, { httpStatus: 422 });
  }
  return clean;
}

function encodeOffsetCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

function decodeOffsetCursor(cursor: string): number {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      offset?: unknown;
    };
    if (
      typeof parsed.offset === 'number' &&
      Number.isInteger(parsed.offset) &&
      parsed.offset >= 0
    ) {
      return parsed.offset;
    }
  } catch {
    // fall through
  }
  throw new ProviderError('Invalid pagination cursor.', { httpStatus: 422 });
}

/**
 * `StorageProvider`, `TreeInspectionProvider`, and `ControlPlaneRepoProvider` backed by a validated
 * local Git clone synced safely with GitHub (`--force` strictly forbidden).
 */
export class LocalGitStorageProvider
  implements StorageProvider, ControlPlaneRepoProvider, TreeInspectionProvider
{
  private readonly repoRoot: string;
  private readonly owner: string;
  private readonly repo: string;
  private readonly branch: string;
  private readonly runner: GitCliRunner;
  private readonly getPat: () => string | undefined;
  private readonly gitAuthorName: string;
  private readonly gitAuthorEmail: string;
  private readonly allowLocalFileProtocol: boolean;
  private readonly githubApiBaseUrl?: string | undefined;
  private readonly allowInsecureLocalhostTest: boolean;
  private readonly fetchFn?: typeof fetch | undefined;

  private pendingDivergence = false;

  constructor(options: LocalGitProviderOptions) {
    this.repoRoot = options.repoRoot;
    this.owner = options.owner;
    this.repo = options.repo;
    this.branch = options.branch;
    this.runner = options.runner;
    this.getPat = options.getPat;
    this.gitAuthorName = options.gitAuthorName ?? 'GitDB Bot';
    this.gitAuthorEmail = options.gitAuthorEmail ?? 'gitdb@users.noreply.github.com';
    this.allowLocalFileProtocol = Boolean(options.allowLocalFileProtocol);
    this.githubApiBaseUrl = options.githubApiBaseUrl;
    this.allowInsecureLocalhostTest = Boolean(options.allowInsecureLocalhostTest);
    this.fetchFn = options.fetchFn;
  }

  public getRepoRoot(): string {
    return this.repoRoot;
  }

  public hasUnresolvedDivergence(): boolean {
    return this.pendingDivergence;
  }

  public clearDivergenceFlag(): void {
    this.pendingDivergence = false;
  }

  private getControlFallbackProvider(): GitHubStorageProvider {
    const pat = this.getPat();
    if (!pat) {
      throw new ProviderError('GitHub PAT is unavailable for repository metadata inspection.');
    }
    const client = new GitHubRestClient({
      pat,
      apiBaseUrl: this.githubApiBaseUrl,
      allowInsecureLocalhostTest: this.allowInsecureLocalhostTest,
      fetchFn: this.fetchFn,
    });
    return new GitHubStorageProvider({
      owner: this.owner,
      repo: this.repo,
      branch: this.branch,
      client,
    });
  }

  private async runGit(
    args: readonly string[],
    opts: {
      includePackFlags?: boolean | undefined;
      withAuth?: boolean | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ) {
    return this.runner.exec(['-C', this.repoRoot, ...args], {
      pat: opts.withAuth ? this.getPat() : undefined,
      includePackMemoryFlags: opts.includePackFlags,
      allowLocalFileProtocol: this.allowLocalFileProtocol,
      signal: opts.signal,
    });
  }

  private async getLocalBlobSha(cleanPath: string, signal?: AbortSignal): Promise<string | null> {
    const safePath = resolveSafeRepoPath(this.repoRoot, cleanPath);
    if (!existsSync(safePath)) {
      return null;
    }
    const res = await this.runGit(['hash-object', '-t', 'blob', '--', cleanPath], { signal });
    const sha = res.stdout.trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  }

  public async getHeadCommitAndTree(
    signal?: AbortSignal
  ): Promise<{ commitSha: string; treeSha: string }> {
    const res = await this.runGit(['rev-parse', 'HEAD', 'HEAD^{tree}'], { signal });
    const lines = res.stdout
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return {
      commitSha: lines[0] ?? '',
      treeSha: lines[1] ?? '',
    };
  }

  public async ensureOriginConfigured(): Promise<void> {
    const res = await this.runGit(['remote', 'get-url', 'origin']);
    const url = res.stdout.trim();
    if (!this.allowLocalFileProtocol) {
      validateGitHubCloneUrl(url);
    }
  }

  public async configureAuthorIfMissing(): Promise<void> {
    await this.runGit(['config', 'user.name', this.gitAuthorName]);
    await this.runGit(['config', 'user.email', this.gitAuthorEmail]);
  }

  public async getDocument(path: string, signal?: AbortSignal): Promise<StoredDocument | null> {
    const cleanPath = normalizeRelPath(path);
    const safePath = resolveSafeRepoPath(this.repoRoot, cleanPath);

    let rawContent: string;
    try {
      rawContent = await readFile(safePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawContent);
    } catch (err) {
      throw new ProviderError(`Corrupted JSON document at "${cleanPath}".`, { cause: err });
    }

    const sanitized = sanitizePayload(parsed);
    const [revision, head] = await Promise.all([
      this.getLocalBlobSha(cleanPath, signal),
      this.getHeadCommitAndTree(signal),
    ]);

    if (!revision) {
      return null;
    }

    const fileName = cleanPath.split('/').pop() ?? '';
    const rawId = fileName.endsWith('.json') ? fileName.slice(0, -5) : fileName;
    const id = isValidObjectId(rawId) ? rawId : fileName;

    return {
      id,
      path: cleanPath,
      revision,
      observedCommitSha: head.commitSha,
      value: sanitized,
    };
  }

  public async listPaths(
    prefix: string,
    cursor?: string,
    limit = 20,
    signal?: AbortSignal
  ): Promise<ListPathsResult> {
    const cleanPrefix = prefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const args = cleanPrefix
      ? ['ls-tree', '-r', '--name-only', 'HEAD', '--', cleanPrefix]
      : ['ls-tree', '-r', '--name-only', 'HEAD'];

    let stdout = '';
    try {
      const res = await this.runGit(args, { signal });
      stdout = res.stdout;
    } catch (err) {
      // Empty / unborn branch returns empty list cleanly.
      if (err instanceof ProviderError && err.message.includes('Not a valid object name')) {
        return { paths: [] };
      }
      throw err;
    }

    const allPaths = stdout
      .split(/\r?\n/)
      .map((p) => p.trim())
      .filter((p) => {
        if (!p.endsWith('.json')) return false;
        const base = (p.split('/').pop() ?? '').slice(0, -5);
        return OBJECT_ID_REGEX.test(base);
      })
      .sort();

    const offset = cursor ? decodeOffsetCursor(cursor) : 0;
    const boundedLimit = Math.max(1, Math.min(limit, 100));
    const page = allPaths.slice(offset, offset + boundedLimit);
    const nextOffset = offset + page.length;

    return {
      paths: page,
      ...(nextOffset < allPaths.length ? { nextCursor: encodeOffsetCursor(nextOffset) } : {}),
    };
  }

  public async putDocument(
    path: string,
    value: Record<string, unknown>,
    precondition: WritePrecondition,
    options: WriteOperationOptions = {}
  ): Promise<CommitResult> {
    return this.commitAndPushTextFile(
      path,
      JSON.stringify(value, null, 2) + '\n',
      precondition,
      options.commitMessage ?? `gitdb: put ${path}`,
      options.signal
    );
  }

  private async commitAndPushTextFile(
    rawPath: string,
    textContent: string,
    precondition: WritePrecondition,
    commitMessage: string,
    signal?: AbortSignal
  ): Promise<CommitResult> {
    if (this.pendingDivergence) {
      throw new ConflictError(
        'Local clone has unpushed/diverged commits awaiting reconciliation before further writes.'
      );
    }

    const cleanPath = normalizeRelPath(rawPath);
    const safePath = resolveSafeRepoPath(this.repoRoot, cleanPath);
    const currentSha = await this.getLocalBlobSha(cleanPath, signal);

    if (precondition.kind === 'absent' && currentSha !== null) {
      throw new ConflictError(`Document already exists at "${cleanPath}".`);
    }
    if (precondition.kind === 'revision' && currentSha !== precondition.revision) {
      throw new ConflictError(`Revision mismatch at "${cleanPath}".`, {
        expected: precondition.revision,
        actual: currentSha,
      });
    }

    const dir = dirname(safePath);
    await mkdir(dir, { recursive: true });
    const tmpFile = join(dir, `.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
    await writeFile(tmpFile, textContent, 'utf8');
    await rename(tmpFile, safePath);

    await this.configureAuthorIfMissing();
    await this.runGit(['add', '--', cleanPath], { signal });

    // Commit only if index changed relative to HEAD.
    let diffChanged = true;
    try {
      await this.runGit(['diff', '--cached', '--quiet', '--', cleanPath], { signal });
      diffChanged = false;
    } catch {
      diffChanged = true;
    }

    if (diffChanged) {
      await this.runGit(['commit', '-m', commitMessage, '--', cleanPath], { signal });
    }

    await this.pushHeadConfirmed(signal);

    const [revision, head] = await Promise.all([
      this.getLocalBlobSha(cleanPath, signal),
      this.getHeadCommitAndTree(signal),
    ]);

    if (!revision) {
      throw new ProviderError(`Committed file "${cleanPath}" missing blob SHA.`);
    }

    return {
      revision,
      commitSha: head.commitSha,
      treeSha: head.treeSha,
    };
  }

  public async deleteDocument(
    path: string,
    expectedRevision: string,
    options: WriteOperationOptions = {}
  ): Promise<DeleteResult> {
    if (this.pendingDivergence) {
      throw new ConflictError(
        'Local clone has unpushed/diverged commits awaiting reconciliation before further deletes.'
      );
    }

    const cleanPath = normalizeRelPath(path);
    resolveSafeRepoPath(this.repoRoot, cleanPath);
    const currentSha = await this.getLocalBlobSha(cleanPath, options.signal);

    if (!currentSha) {
      throw new NotFoundError(`Document at "${cleanPath}" was not found.`);
    }
    if (currentSha !== expectedRevision) {
      throw new ConflictError(`Delete revision mismatch at "${cleanPath}".`, {
        expected: expectedRevision,
        actual: currentSha,
      });
    }

    await this.configureAuthorIfMissing();
    await this.runGit(['rm', '-f', '--', cleanPath], { signal: options.signal });
    await this.runGit(['commit', '-m', options.commitMessage ?? `gitdb: delete ${cleanPath}`], {
      signal: options.signal,
    });

    await this.pushHeadConfirmed(options.signal);
    const head = await this.getHeadCommitAndTree(options.signal);
    return {
      commitSha: head.commitSha,
      treeSha: head.treeSha,
    };
  }

  public async applyBatch(
    operations: readonly CommitBatchOperation[],
    options: BatchCommitOptions = {}
  ): Promise<BatchCommitResult> {
    if (this.pendingDivergence) {
      throw new ConflictError(
        'Local clone has unpushed/diverged commits awaiting reconciliation before further batch writes.'
      );
    }

    const normalized = validateBatchOperations(operations, {
      maxBatchOps: options.maxBatchOps,
      maxBatchBytes: options.maxBatchBytes,
    });

    if (options.expectedHeadCommitSha) {
      const head = await this.getHeadCommitAndTree(options.signal);
      if (head.commitSha !== options.expectedHeadCommitSha) {
        throw new ConflictError(
          'Local repository HEAD advanced concurrently before batch commit.',
          {
            expectedHeadCommitSha: options.expectedHeadCommitSha,
            actualHeadCommitSha: head.commitSha,
          }
        );
      }
    }

    const existedInHead = new Set<string>();
    const safePaths = new Map<string, string>();
    for (const op of normalized) {
      const safePath = resolveSafeRepoPath(this.repoRoot, op.path);
      safePaths.set(op.path, safePath);
      const currentSha = await this.getLocalBlobSha(op.path, options.signal);

      if (currentSha !== null) {
        existedInHead.add(op.path);
      }

      if (op.kind === 'put') {
        if (op.preconditionKind === 'absent' && currentSha !== null) {
          throw new ConflictError(`Resource already exists at "${op.path}".`);
        }
        if (op.preconditionKind === 'revision' && currentSha !== op.expectedRevision) {
          throw new ConflictError(`Revision mismatch at "${op.path}".`, {
            expected: op.expectedRevision,
            actual: currentSha,
          });
        }
      } else {
        if (currentSha === null) {
          if (!op.allowMissing) {
            throw new NotFoundError(`Resource at "${op.path}" was not found for batch delete.`);
          }
          continue;
        }
        if (op.expectedRevision && currentSha !== op.expectedRevision) {
          throw new ConflictError(`Delete revision mismatch at "${op.path}".`, {
            expected: op.expectedRevision,
            actual: currentSha,
          });
        }
      }
    }

    const putOps = normalized.filter((op) => op.kind === 'put');
    const effectiveDeleteOps = normalized.filter(
      (op) => op.kind === 'delete' && existedInHead.has(op.path)
    );

    if (putOps.length === 0 && effectiveDeleteOps.length === 0) {
      const head = await this.getHeadCommitAndTree(options.signal);
      return {
        commitSha: head.commitSha,
        treeSha: head.treeSha,
        revisions: {},
        deletedPaths: [],
      };
    }

    const rollbackChanges = async (): Promise<void> => {
      const allPaths = normalized.map((op) => op.path);
      try {
        await this.runGit(['reset', '-q', 'HEAD', '--', ...allPaths]);
      } catch {
        // Ignore reset failure if staging had not occurred yet.
      }
      const existingToRestore = allPaths.filter((p) => existedInHead.has(p));
      if (existingToRestore.length > 0) {
        await this.runGit(['checkout', '-q', '--', ...existingToRestore]).catch(() => undefined);
      }
      for (const op of putOps) {
        if (!existedInHead.has(op.path)) {
          const safe = safePaths.get(op.path);
          if (safe) await safeUnlinkIfExists(safe);
        }
      }
    };

    try {
      for (const op of putOps) {
        const safePath = safePaths.get(op.path)!;
        const dir = dirname(safePath);
        await mkdir(dir, { recursive: true });
        const tmpFile = join(dir, `.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
        await writeFile(tmpFile, op.serializedContent ?? '', 'utf8');
        await rename(tmpFile, safePath);
      }

      if (effectiveDeleteOps.length > 0) {
        await this.runGit(['rm', '-f', '--', ...effectiveDeleteOps.map((op) => op.path)], {
          signal: options.signal,
        });
      }
      if (putOps.length > 0) {
        await this.runGit(['add', '--', ...putOps.map((op) => op.path)], {
          signal: options.signal,
        });
      }

      await this.configureAuthorIfMissing();
      let hasStagedChanges = true;
      try {
        await this.runGit(['diff', '--cached', '--quiet'], { signal: options.signal });
        hasStagedChanges = false;
      } catch {
        hasStagedChanges = true;
      }

      if (hasStagedChanges) {
        const msg =
          options.commitMessage ??
          `gitdb: atomic batch (${putOps.length} put, ${effectiveDeleteOps.length} delete)`;
        await this.runGit(['commit', '-m', msg], { signal: options.signal });
      }
    } catch (err) {
      await rollbackChanges();
      throw err;
    }

    await this.pushHeadConfirmed(options.signal);

    const head = await this.getHeadCommitAndTree(options.signal);
    const revisions: Record<string, string> = {};
    for (const op of putOps) {
      const sha = await this.getLocalBlobSha(op.path, options.signal);
      if (!sha) {
        throw new ProviderError(`Committed batch file "${op.path}" missing blob SHA.`);
      }
      revisions[op.path] = sha;
    }

    return {
      commitSha: head.commitSha,
      treeSha: head.treeSha,
      revisions,
      deletedPaths: effectiveDeleteOps.map((op) => op.path),
    };
  }

  /**
   * Executes strict fast-forward push (`--force` strictly prohibited) and confirms remote updated.
   */
  public async pushHeadConfirmed(signal?: AbortSignal): Promise<void> {
    try {
      // Explicitly never pass --force or --force-with-lease for v1 single-writer durability.
      await this.runGit(['push', 'origin', `HEAD:refs/heads/${this.branch}`], {
        includePackFlags: true,
        withAuth: true,
        signal,
      });
      this.pendingDivergence = false;
    } catch (err) {
      this.pendingDivergence = true;
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (
        msg.includes('non-fast-forward') ||
        msg.includes('rejected') ||
        msg.includes('fetch first')
      ) {
        throw new ConflictError(
          'Remote repository advanced concurrently; local commit preserved awaiting explicit reconciliation.',
          undefined,
          err
        );
      }
      throw new ServiceUnavailableError(
        `Git push to remote failed; local commit preserved unconfirmed: ${err instanceof Error ? err.message : String(err)}`,
        5,
        undefined,
        err
      );
    }
  }

  public async fetchOrigin(signal?: AbortSignal): Promise<void> {
    await this.runGit(['fetch', 'origin', this.branch], {
      includePackFlags: true,
      withAuth: true,
      signal,
    });
  }

  public async getAheadBehindCounts(
    signal?: AbortSignal
  ): Promise<{ localHead: string; remoteHead: string; ahead: number; behind: number }> {
    const localRes = await this.runGit(['rev-parse', 'HEAD'], { signal });
    const remoteRes = await this.runGit(['rev-parse', `refs/remotes/origin/${this.branch}`], {
      signal,
    });
    const localHead = localRes.stdout.trim();
    const remoteHead = remoteRes.stdout.trim();

    const revList = await this.runGit(
      ['rev-list', '--left-right', '--count', `${localHead}...${remoteHead}`],
      { signal }
    );
    const parts = revList.stdout.trim().split(/\s+/);
    const ahead = Number(parts[0] ?? 0);
    const behind = Number(parts[1] ?? 0);
    return { localHead, remoteHead, ahead, behind };
  }

  public async fastForwardToRemote(signal?: AbortSignal): Promise<string[]> {
    const beforeHead = (await this.getHeadCommitAndTree(signal)).commitSha;
    await this.runGit(['merge', '--ff-only', `refs/remotes/origin/${this.branch}`], { signal });
    const afterHead = (await this.getHeadCommitAndTree(signal)).commitSha;

    if (beforeHead === afterHead) {
      return [];
    }

    const changedRes = await this.runGit(['diff', '--name-only', `${beforeHead}..${afterHead}`], {
      signal,
    });
    this.pendingDivergence = false;
    return changedRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }

  public async getRepositoryHead(signal?: AbortSignal): Promise<RepositoryHead> {
    return this.getHeadCommitAndTree(signal);
  }

  public async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const cli = await this.runner.checkGitCli(signal);
    const exists = existsSync(join(this.repoRoot, '.git'));
    let headSha: string | undefined;
    if (exists) {
      try {
        headSha = (await this.getHeadCommitAndTree(signal)).commitSha;
      } catch {
        headSha = undefined;
      }
    }
    return {
      ok: cli.ok && exists && Boolean(headSha),
      details: {
        gitCli: cli.version,
        repoRoot: this.repoRoot,
        headSha,
        pendingDivergence: this.pendingDivergence,
      },
    };
  }

  public async getTree(
    treeSha: string,
    options: { recursive?: boolean | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<RepositoryTreeResult> {
    const args = options.recursive ? ['ls-tree', '-r', treeSha] : ['ls-tree', treeSha];
    const res = await this.runGit(args, { signal: options.signal });
    const entries: RepositoryTreeResult['entries'] = [];

    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      // Format: <mode> <type> <sha>\t<path>
      const tabIdx = line.indexOf('\t');
      if (tabIdx < 0) continue;
      const meta = line.slice(0, tabIdx).trim().split(/\s+/);
      const path = line.slice(tabIdx + 1);
      const type = meta[1] as 'blob' | 'tree' | 'commit';
      const sha = meta[2] ?? '';
      if ((type === 'blob' || type === 'tree' || type === 'commit') && sha) {
        entries.push({ path, type, sha });
      }
    }

    return {
      sha: treeSha,
      truncated: false,
      entries,
    };
  }

  public getRepositoryMetadata(owner: string, repo: string): Promise<RepositorySummary> {
    return this.getControlFallbackProvider().getRepositoryMetadata(owner, repo);
  }

  public listAccessibleRepositories(page = 1, perPage = 50): Promise<RepositorySummary[]> {
    return this.getControlFallbackProvider().listAccessibleRepositories(page, perPage);
  }

  public createPrivateRepository(input: CreateRepositoryInput): Promise<RepositorySummary> {
    return this.getControlFallbackProvider().createPrivateRepository(input);
  }

  public async readControlFile(
    path: string,
    signal?: AbortSignal
  ): Promise<ControlPlaneFile | null> {
    const cleanPath = normalizeRelPath(path);
    const safePath = resolveSafeRepoPath(this.repoRoot, cleanPath);
    try {
      const content = await readFile(safePath, 'utf8');
      const revision = await this.getLocalBlobSha(cleanPath, signal);
      if (!revision) return null;
      return { path: cleanPath, revision, content };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  public writeControlFile(
    path: string,
    content: string,
    precondition: WritePrecondition,
    options: WriteOperationOptions = {}
  ): Promise<CommitResult> {
    return this.commitAndPushTextFile(
      path,
      content,
      precondition,
      options.commitMessage ?? `gitdb: update ${path}`,
      options.signal
    );
  }

  public async listControlFiles(prefix: string, signal?: AbortSignal): Promise<string[]> {
    const cleanPrefix = prefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    try {
      const res = await this.runGit(['ls-tree', '-r', '--name-only', 'HEAD', '--', cleanPrefix], {
        signal,
      });
      return res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .sort();
    } catch {
      return [];
    }
  }
}

/**
 * Helper to clean an atomic temp file if leftover during write failure.
 */
export async function safeUnlinkIfExists(filePath: string): Promise<void> {
  await rm(filePath, { force: true }).catch(() => undefined);
}
