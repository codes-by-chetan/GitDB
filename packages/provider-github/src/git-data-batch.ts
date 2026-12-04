import {
  ConflictError,
  NotFoundError,
  ProviderError,
  validateBatchOperations,
  type BatchCommitOptions,
  type BatchCommitResult,
  type CommitBatchOperation,
} from '@gitdb/core';
import { encodeRepoPath, GitHubRestClient } from './client.js';

interface BlobShaResponse {
  sha: string;
}

interface GitTreeCreateResponse {
  sha: string;
}

interface GitCommitCreateResponse {
  sha: string;
  tree: { sha: string };
}

interface GitRefPatchResponse {
  object: { sha: string };
}

interface ContentsHeadCheckResponse {
  type: string;
  sha: string;
}

async function runBoundedConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);

  const runners = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]!, idx);
    }
  });

  await Promise.all(runners);
  return results;
}

/**
 * Executes an atomic multi-file commit via GitHub's Git Data API (`blobs -> tree -> commit -> ref`).
 */
export async function applyGitHubBatchCommit(
  client: GitHubRestClient,
  params: { owner: string; repo: string; branch: string },
  operations: readonly CommitBatchOperation[],
  options: BatchCommitOptions = {}
): Promise<BatchCommitResult> {
  const normalized = validateBatchOperations(operations, {
    maxBatchOps: options.maxBatchOps,
    maxBatchBytes: options.maxBatchBytes,
  });

  const repoBase = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}`;
  const branchEncoded = encodeURIComponent(params.branch);

  const ref = await client.request<{ object: { sha: string } }>(
    `${repoBase}/git/ref/heads/${branchEncoded}`,
    { signal: options.signal }
  );
  const headCommitSha = ref.object.sha;

  if (options.expectedHeadCommitSha && options.expectedHeadCommitSha !== headCommitSha) {
    throw new ConflictError('Repository HEAD advanced concurrently before batch commit.', {
      expectedHeadCommitSha: options.expectedHeadCommitSha,
      actualHeadCommitSha: headCommitSha,
    });
  }

  const headCommit = await client.request<{ sha: string; tree: { sha: string } }>(
    `${repoBase}/git/commits/${headCommitSha}`,
    { signal: options.signal }
  );
  const baseTreeSha = headCommit.tree.sha;

  // Inspect existing revisions for every operation that needs precondition or delete verification.
  const opsNeedingLookup = normalized.filter(
    (op) => op.kind === 'delete' || op.preconditionKind !== 'any'
  );
  const existingShaByPath = new Map<string, string | null>();

  await runBoundedConcurrency(opsNeedingLookup, 4, async (op) => {
    try {
      const entry = await client.request<ContentsHeadCheckResponse | ContentsHeadCheckResponse[]>(
        `${repoBase}/contents/${encodeRepoPath(op.path)}?ref=${encodeURIComponent(headCommitSha)}`,
        { signal: options.signal }
      );
      if (Array.isArray(entry) || entry.type !== 'file') {
        throw new ProviderError(`Expected file at "${op.path}" in batch precondition check.`);
      }
      existingShaByPath.set(op.path, entry.sha);
    } catch (err) {
      if (err instanceof NotFoundError) {
        existingShaByPath.set(op.path, null);
        return;
      }
      throw err;
    }
  });

  // Verify every precondition upfront before creating blobs or mutating trees.
  for (const op of normalized) {
    const existingSha = existingShaByPath.get(op.path) ?? null;

    if (op.kind === 'put') {
      if (op.preconditionKind === 'absent' && existingSha !== null) {
        throw new ConflictError(`Resource already exists at "${op.path}".`);
      }
      if (op.preconditionKind === 'revision' && existingSha !== op.expectedRevision) {
        throw new ConflictError(`Revision precondition failed at "${op.path}".`, {
          expected: op.expectedRevision,
          actual: existingSha,
        });
      }
    } else {
      if (existingSha === null) {
        if (!op.allowMissing) {
          throw new NotFoundError(`Resource at "${op.path}" was not found for batch delete.`);
        }
        continue;
      }
      if (op.expectedRevision && existingSha !== op.expectedRevision) {
        throw new ConflictError(`Delete revision precondition failed at "${op.path}".`, {
          expected: op.expectedRevision,
          actual: existingSha,
        });
      }
    }
  }

  const putOps = normalized.filter((op) => op.kind === 'put');
  const effectiveDeleteOps = normalized.filter(
    (op) => op.kind === 'delete' && existingShaByPath.get(op.path) !== null
  );

  // If every delete had allowMissing=true and no file existed with zero puts, avoid empty commit.
  if (putOps.length === 0 && effectiveDeleteOps.length === 0) {
    return {
      commitSha: headCommitSha,
      treeSha: baseTreeSha,
      revisions: {},
      deletedPaths: [],
    };
  }

  const revisions: Record<string, string> = {};
  await runBoundedConcurrency(putOps, 4, async (op) => {
    const blob = await client.request<BlobShaResponse>(`${repoBase}/git/blobs`, {
      method: 'POST',
      body: {
        content: Buffer.from(op.serializedContent ?? '', 'utf8').toString('base64'),
        encoding: 'base64',
      },
      signal: options.signal,
    });
    revisions[op.path] = blob.sha;
  });

  const treeEntries: Array<{
    path: string;
    mode: '100644';
    type: 'blob';
    sha: string | null;
  }> = [];

  for (const op of putOps) {
    treeEntries.push({
      path: op.path,
      mode: '100644',
      type: 'blob',
      sha: revisions[op.path]!,
    });
  }
  for (const op of effectiveDeleteOps) {
    treeEntries.push({
      path: op.path,
      mode: '100644',
      type: 'blob',
      sha: null,
    });
  }

  const newTree = await client.request<GitTreeCreateResponse>(`${repoBase}/git/trees`, {
    method: 'POST',
    body: {
      base_tree: baseTreeSha,
      tree: treeEntries,
    },
    signal: options.signal,
  });

  const newCommit = await client.request<GitCommitCreateResponse>(`${repoBase}/git/commits`, {
    method: 'POST',
    body: {
      message:
        options.commitMessage ??
        `gitdb: atomic batch (${putOps.length} put, ${effectiveDeleteOps.length} delete)`,
      tree: newTree.sha,
      parents: [headCommitSha],
    },
    signal: options.signal,
  });

  const updatedRef = await client.request<GitRefPatchResponse>(
    `${repoBase}/git/refs/heads/${branchEncoded}`,
    {
      method: 'PATCH',
      body: {
        sha: newCommit.sha,
        force: false,
      },
      signal: options.signal,
    }
  );

  return {
    commitSha: updatedRef.object.sha || newCommit.sha,
    treeSha: newCommit.tree?.sha ?? newTree.sha,
    revisions,
    deletedPaths: effectiveDeleteOps.map((op) => op.path),
  };
}
