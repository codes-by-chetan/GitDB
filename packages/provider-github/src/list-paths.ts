import { NotFoundError, ProviderError, type ListPathsResult } from '@gitdb/core';
import { OBJECT_ID_REGEX } from '@gitdb/schema';
import type { GitHubRestClient } from './client.js';

interface GitTreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
}

interface GitTreeResponse {
  sha: string;
  tree: GitTreeEntry[];
  truncated?: boolean | undefined;
}

interface SubtreeFrame {
  treeSha: string;
  prefix: string;
  nextIndex: number;
}

interface TruncatedCursorState {
  kind: 'dfs';
  stack: SubtreeFrame[];
}

export interface ListPathsParams {
  owner: string;
  repo: string;
  branch: string;
  prefix: string;
  cursor?: string | undefined;
  limit?: number | undefined;
  maxApiCallsPerList?: number | undefined;
  signal?: AbortSignal | undefined;
}

function normalizePrefix(prefix: string): string {
  return prefix.replace(/^\/+|\/+$/g, '');
}

function isDocumentJsonFile(entryPath: string): boolean {
  if (!entryPath.endsWith('.json')) return false;
  const lastSlash = entryPath.lastIndexOf('/');
  const fileName = lastSlash >= 0 ? entryPath.slice(lastSlash + 1) : entryPath;
  const baseName = fileName.slice(0, -5);
  return OBJECT_ID_REGEX.test(baseName);
}

function encodeCursor(state: unknown): string {
  return Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { kind: 'offset'; offset: number } | TruncatedCursorState {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (parsed['kind'] === 'offset' && typeof parsed['offset'] === 'number') {
      return { kind: 'offset', offset: Math.max(0, Math.floor(parsed['offset'])) };
    }
    if (parsed['kind'] === 'dfs' && Array.isArray(parsed['stack'])) {
      return parsed as unknown as TruncatedCursorState;
    }
  } catch {
    // Fall through to error.
  }
  throw new ProviderError('Invalid pagination cursor.', { httpStatus: 422 });
}

async function resolveSubtreeSha(
  client: GitHubRestClient,
  owner: string,
  repo: string,
  branch: string,
  prefix: string,
  budget: { remaining: number },
  signal?: AbortSignal
): Promise<string | null> {
  let currentTreeSha: string;
  try {
    budget.remaining--;
    const ref = await client.request<{ object: { sha: string } }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`,
      { signal }
    );
    budget.remaining--;
    const commit = await client.request<{ tree: { sha: string } }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${ref.object.sha}`,
      { signal }
    );
    currentTreeSha = commit.tree.sha;
  } catch (err) {
    if (err instanceof NotFoundError) {
      return null;
    }
    throw err;
  }

  const normalized = normalizePrefix(prefix);
  if (!normalized) {
    return currentTreeSha;
  }

  for (const segment of normalized.split('/')) {
    if (budget.remaining <= 0) {
      throw new ProviderError('List request exceeded per-call GitHub API budget.', {
        httpStatus: 503,
        retryable: true,
      });
    }
    budget.remaining--;
    const tree = await client.request<GitTreeResponse>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${currentTreeSha}`,
      { signal }
    );
    const match = tree.tree.find((entry) => entry.type === 'tree' && entry.path === segment);
    if (!match) {
      return null;
    }
    currentTreeSha = match.sha;
  }

  return currentTreeSha;
}

/**
 * Lists document paths under a repository prefix using the recursive Git Trees API first,
 * falling back to bounded cursor-driven subtree traversal if GitHub truncates the tree response.
 */
export async function listPathsFromTrees(
  client: GitHubRestClient,
  params: ListPathsParams
): Promise<ListPathsResult> {
  const limit = Math.max(1, Math.min(params.limit ?? 20, 100));
  const normalizedPrefix = normalizePrefix(params.prefix);
  const budget = { remaining: Math.max(4, params.maxApiCallsPerList ?? 25) };

  const decoded = params.cursor ? decodeCursor(params.cursor) : null;

  // Continue truncated DFS cursor directly without re-walking prefix root.
  if (decoded && decoded.kind === 'dfs') {
    return traverseSubtreeDfs(client, params, decoded.stack, limit, budget);
  }

  const subtreeSha = await resolveSubtreeSha(
    client,
    params.owner,
    params.repo,
    params.branch,
    normalizedPrefix,
    budget,
    params.signal
  );

  if (!subtreeSha) {
    return { paths: [] };
  }

  budget.remaining--;
  const recursiveTree = await client.request<GitTreeResponse>(
    `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/git/trees/${subtreeSha}?recursive=1`,
    { signal: params.signal }
  );

  if (!recursiveTree.truncated) {
    const allPaths = recursiveTree.tree
      .filter((entry) => entry.type === 'blob' && isDocumentJsonFile(entry.path))
      .map((entry) => (normalizedPrefix ? `${normalizedPrefix}/${entry.path}` : entry.path))
      .sort();

    const offset = decoded?.kind === 'offset' ? decoded.offset : 0;
    const page = allPaths.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    return {
      paths: page,
      ...(nextOffset < allPaths.length
        ? { nextCursor: encodeCursor({ kind: 'offset', offset: nextOffset }) }
        : {}),
    };
  }

  return traverseSubtreeDfs(
    client,
    params,
    [{ treeSha: subtreeSha, prefix: normalizedPrefix, nextIndex: 0 }],
    limit,
    budget
  );
}

async function traverseSubtreeDfs(
  client: GitHubRestClient,
  params: ListPathsParams,
  initialStack: SubtreeFrame[],
  limit: number,
  budget: { remaining: number }
): Promise<ListPathsResult> {
  const stack = initialStack.map((f) => ({ ...f }));
  const treeCache = new Map<string, GitTreeEntry[]>();
  const collected: string[] = [];

  while (stack.length > 0 && collected.length < limit) {
    const top = stack[stack.length - 1]!;
    let entries = treeCache.get(top.treeSha);

    if (!entries) {
      if (budget.remaining <= 0) {
        return {
          paths: collected,
          nextCursor: encodeCursor({ kind: 'dfs', stack }),
        };
      }
      budget.remaining--;
      const res = await client.request<GitTreeResponse>(
        `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/git/trees/${top.treeSha}`,
        { signal: params.signal }
      );
      entries = [...res.tree].sort((a, b) => a.path.localeCompare(b.path));
      treeCache.set(top.treeSha, entries);
    }

    if (top.nextIndex >= entries.length) {
      stack.pop();
      continue;
    }

    const entry = entries[top.nextIndex]!;
    top.nextIndex++;
    const fullPath = top.prefix ? `${top.prefix}/${entry.path}` : entry.path;

    if (entry.type === 'tree') {
      stack.push({ treeSha: entry.sha, prefix: fullPath, nextIndex: 0 });
    } else if (entry.type === 'blob' && isDocumentJsonFile(entry.path)) {
      collected.push(fullPath);
    }
  }

  return {
    paths: collected,
    ...(stack.length > 0 ? { nextCursor: encodeCursor({ kind: 'dfs', stack }) } : {}),
  };
}
