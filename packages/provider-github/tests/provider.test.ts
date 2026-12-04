import { describe, expect, it, vi } from 'vitest';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  ServiceUnavailableError,
  UnauthorizedError,
} from '@gitdb/core';
import { GitHubRestClient, GitHubStorageProvider, type GitHubRateTelemetry } from '../src/index.js';
import { generateObjectId, documentPath } from '@gitdb/schema';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function asUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function bodyString(init?: Parameters<typeof fetch>[1]): string {
  return typeof init?.body === 'string' ? init.body : '';
}

describe('GitHubRestClient and GitHubStorageProvider', () => {
  const secretPat = 'github_pat_11TESTSECRET_000000000000000000';

  it('rejects SSRF non-GitHub API URLs and parses rate headers + maps errors safely', async () => {
    expect(
      () => new GitHubRestClient({ pat: secretPat, apiBaseUrl: 'https://evil.example.com' })
    ).toThrow();

    const telemetries: GitHubRateTelemetry[] = [];
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ message: `Bad token ${secretPat}` }, 401, {
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': '4999',
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({ message: 'API rate limit exceeded' }, 403, {
          'x-ratelimit-remaining': '0',
          'retry-after': '17',
        })
      )
      .mockResolvedValueOnce(jsonResponse({ message: 'Forbidden' }, 403))
      .mockResolvedValueOnce(jsonResponse({ message: 'Missing' }, 404))
      .mockResolvedValueOnce(jsonResponse({ message: 'does not match sha' }, 422))
      .mockResolvedValueOnce(jsonResponse({ message: 'Conflict' }, 409))
      .mockResolvedValueOnce(jsonResponse({ message: 'Down' }, 502));

    const client = new GitHubRestClient({
      pat: secretPat,
      fetchFn,
      onRateTelemetry: (t) => telemetries.push(t),
    });

    await expect(client.request('/user')).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(client.request('/user')).rejects.toSatisfy(
      (err: unknown) => err instanceof RateLimitError && err.retryAfterSeconds === 17
    );
    await expect(client.request('/user')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(client.request('/user')).rejects.toBeInstanceOf(NotFoundError);
    await expect(client.request('/user')).rejects.toBeInstanceOf(ConflictError);
    await expect(client.request('/user')).rejects.toBeInstanceOf(ConflictError);
    await expect(client.request('/user')).rejects.toBeInstanceOf(ServiceUnavailableError);

    expect(telemetries).toHaveLength(7);
    expect(telemetries[0]?.limit).toBe(5000);
  });

  it('enforces absent/revision preconditions, propagates commitSha, and falls back to Blobs API', async () => {
    const id = generateObjectId();
    const path = documentPath('users', id);
    const doc = { _id: id, name: 'Ada' };
    const encoded = Buffer.from(JSON.stringify(doc)).toString('base64');

    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      await Promise.resolve();
      const url = asUrl(input);
      const method = init?.method ?? 'GET';

      if (method === 'PUT' && url.includes(`/contents/${path}`)) {
        const body = JSON.parse(bodyString(init)) as Record<string, unknown>;
        if (!body['sha']) {
          return jsonResponse(
            {
              content: { sha: 'blob_v1' },
              commit: { sha: 'commit_1', tree: { sha: 'tree_1' } },
            },
            201
          );
        }
        return jsonResponse(
          {
            content: { sha: 'blob_v2' },
            commit: { sha: 'commit_2', tree: { sha: 'tree_2' } },
          },
          200
        );
      }

      if (method === 'GET' && url.includes(`/contents/${path}`)) {
        // Simulate >1MB file where Contents omits content and requires Git Blobs fallback.
        return jsonResponse({ type: 'file', sha: 'blob_v2', path });
      }

      if (method === 'GET' && url.includes('/git/blobs/blob_v2')) {
        return jsonResponse({ content: encoded, encoding: 'base64' });
      }

      if (method === 'DELETE' && url.includes(`/contents/${path}`)) {
        return jsonResponse({
          content: null,
          commit: { sha: 'commit_3', tree: { sha: 'tree_3' } },
        });
      }

      return jsonResponse({ message: 'Not Found' }, 404);
    });

    const client = new GitHubRestClient({ pat: secretPat, fetchFn });
    const provider = new GitHubStorageProvider({
      owner: 'alice',
      repo: 'gitdb-data',
      branch: 'main',
      client,
    });

    const created = await provider.putDocument(path, doc, { kind: 'absent' });
    expect(created).toEqual({ revision: 'blob_v1', commitSha: 'commit_1', treeSha: 'tree_1' });

    const updated = await provider.putDocument(path, doc, {
      kind: 'revision',
      revision: 'blob_v1',
    });
    expect(updated).toEqual({ revision: 'blob_v2', commitSha: 'commit_2', treeSha: 'tree_2' });

    const fetched = await provider.getDocument(path);
    expect(fetched).toEqual({ id, path, revision: 'blob_v2', value: doc });

    const deleted = await provider.deleteDocument(path, 'blob_v2');
    expect(deleted).toEqual({ commitSha: 'commit_3', treeSha: 'tree_3' });
  });

  it('lists paths via recursive Trees API and falls back to bounded DFS when truncated', async () => {
    const id1 = '674d9b20a3f92c8b71000001';
    const id2 = '674d9b20a3f92c8b71000002';
    const id3 = '674d9b20a3f92c8b71000003';

    let truncatedMode = false;
    const fetchFn = vi.fn<typeof fetch>(async (input) => {
      await Promise.resolve();
      const url = asUrl(input);
      if (url.endsWith('/git/ref/heads/main')) {
        return jsonResponse({ object: { sha: 'head_commit' } });
      }
      if (url.endsWith('/git/commits/head_commit')) {
        return jsonResponse({ sha: 'head_commit', tree: { sha: 'root_tree' } });
      }
      if (url.endsWith('/git/trees/root_tree')) {
        return jsonResponse({
          sha: 'root_tree',
          tree: [{ path: 'collections', type: 'tree', sha: 'coll_root' }],
        });
      }
      if (url.endsWith('/git/trees/coll_root')) {
        return jsonResponse({
          sha: 'coll_root',
          tree: [{ path: 'users', type: 'tree', sha: 'users_tree' }],
        });
      }
      if (url.endsWith('/git/trees/users_tree?recursive=1')) {
        if (!truncatedMode) {
          return jsonResponse({
            sha: 'users_tree',
            truncated: false,
            tree: [
              { path: `aa/${id1}.json`, type: 'blob', sha: 'b1' },
              { path: `bb/${id2}.json`, type: 'blob', sha: 'b2' },
              { path: 'README.txt', type: 'blob', sha: 'ignore' },
            ],
          });
        }
        return jsonResponse({ sha: 'users_tree', truncated: true, tree: [] });
      }
      if (url.endsWith('/git/trees/users_tree')) {
        return jsonResponse({
          sha: 'users_tree',
          tree: [
            { path: 'aa', type: 'tree', sha: 'bucket_aa' },
            { path: 'cc', type: 'tree', sha: 'bucket_cc' },
          ],
        });
      }
      if (url.endsWith('/git/trees/bucket_aa')) {
        return jsonResponse({
          sha: 'bucket_aa',
          tree: [{ path: `${id1}.json`, type: 'blob', sha: 'b1' }],
        });
      }
      if (url.endsWith('/git/trees/bucket_cc')) {
        return jsonResponse({
          sha: 'bucket_cc',
          tree: [{ path: `${id3}.json`, type: 'blob', sha: 'b3' }],
        });
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    });

    const client = new GitHubRestClient({ pat: secretPat, fetchFn });
    const provider = new GitHubStorageProvider({
      owner: 'alice',
      repo: 'gitdb-data',
      branch: 'main',
      client,
    });

    const page1 = await provider.listPaths('collections/users', undefined, 1);
    expect(page1.paths).toEqual([`collections/users/aa/${id1}.json`]);
    expect(page1.nextCursor).toBeDefined();

    const page2 = await provider.listPaths('collections/users', page1.nextCursor, 10);
    expect(page2.paths).toEqual([`collections/users/bb/${id2}.json`]);
    expect(page2.nextCursor).toBeUndefined();

    // Now test truncated fallback DFS across pages
    truncatedMode = true;
    const dfsPage1 = await provider.listPaths('collections/users', undefined, 1);
    expect(dfsPage1.paths).toEqual([`collections/users/aa/${id1}.json`]);
    expect(dfsPage1.nextCursor).toBeDefined();

    const dfsPage2 = await provider.listPaths('collections/users', dfsPage1.nextCursor, 5);
    expect(dfsPage2.paths).toEqual([`collections/users/cc/${id3}.json`]);
    expect(dfsPage2.nextCursor).toBeUndefined();
  });

  it('lists repos, enforces private:true on repo creation, and performs .gitdb control-plane I/O', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      await Promise.resolve();
      const url = asUrl(input);
      const method = init?.method ?? 'GET';
      if (method === 'POST' && url.endsWith('/user/repos')) {
        const payload = JSON.parse(bodyString(init)) as Record<string, unknown>;
        expect(payload['private']).toBe(true);
        return jsonResponse({
          name: 'gitdb-store',
          full_name: 'alice/gitdb-store',
          private: true,
          default_branch: 'main',
          owner: { login: 'alice' },
          permissions: { pull: true, push: true, admin: true },
        });
      }
      if (method === 'GET' && url.includes('/contents/.gitdb/config.json')) {
        return jsonResponse({
          type: 'file',
          sha: 'cfg_sha',
          path: '.gitdb/config.json',
          encoding: 'base64',
          content: Buffer.from('{"formatVersion":1}').toString('base64'),
        });
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    });

    const client = new GitHubRestClient({ pat: secretPat, fetchFn });
    const provider = new GitHubStorageProvider({
      owner: 'alice',
      repo: 'gitdb-store',
      branch: 'main',
      client,
    });

    const createdRepo = await provider.createPrivateRepository({
      name: 'gitdb-store',
      private: true,
    });
    expect(createdRepo.private).toBe(true);
    expect(createdRepo.permissions.push).toBe(true);

    const cfg = await provider.readControlFile('.gitdb/config.json');
    expect(cfg).toEqual({
      path: '.gitdb/config.json',
      revision: 'cfg_sha',
      content: '{"formatVersion":1}',
    });
  });

  it('commits atomic multi-file Git Data API batches with preconditions and force:false ref updates', async () => {
    const blobs = new Map<string, string>();
    const files = new Map<string, { sha: string; content: string }>([
      ['databases/app/indexes/old.json', { sha: 'old_idx_sha', content: '{"_id":"old"}' }],
    ]);
    let headCommitSha = 'head_commit_1';
    let baseTreeSha = 'base_tree_1';
    let seq = 1;
    let forcePatchCalled = false;
    let simulateNonFastForward = false;

    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      await Promise.resolve();
      const url = asUrl(input);
      const method = init?.method ?? 'GET';

      if (method === 'GET' && url.includes('/git/ref/heads/main')) {
        return jsonResponse({ object: { sha: headCommitSha } });
      }
      if (method === 'GET' && url.includes(`/git/commits/${headCommitSha}`)) {
        return jsonResponse({ sha: headCommitSha, tree: { sha: baseTreeSha } });
      }
      if (method === 'GET' && url.includes('/contents/')) {
        const cleanUrl = url.split('?')[0]!;
        const rel = cleanUrl.split('/contents/')[1]!.split('/').map(decodeURIComponent).join('/');
        const rec = files.get(rel);
        if (!rec) return jsonResponse({ message: 'Not Found' }, 404);
        return jsonResponse({ type: 'file', sha: rec.sha, path: rel });
      }
      if (method === 'POST' && url.endsWith('/git/blobs')) {
        const payload = JSON.parse(bodyString(init)) as { content: string };
        const sha = `blob_sha_${seq++}`;
        blobs.set(sha, Buffer.from(payload.content, 'base64').toString('utf8'));
        return jsonResponse({ sha }, 201);
      }
      if (method === 'POST' && url.endsWith('/git/trees')) {
        const payload = JSON.parse(bodyString(init)) as {
          base_tree: string;
          tree: Array<{ path: string; sha: string | null }>;
        };
        expect(payload.base_tree).toBe(baseTreeSha);
        for (const entry of payload.tree) {
          if (entry.sha === null) {
            files.delete(entry.path);
          } else {
            files.set(entry.path, { sha: entry.sha, content: blobs.get(entry.sha) ?? '' });
          }
        }
        return jsonResponse({ sha: 'tree_sha_2' }, 201);
      }
      if (method === 'POST' && url.endsWith('/git/commits')) {
        return jsonResponse({ sha: 'commit_sha_2', tree: { sha: 'tree_sha_2' } }, 201);
      }
      if (method === 'PATCH' && url.includes('/git/refs/heads/main')) {
        const payload = JSON.parse(bodyString(init)) as { sha: string; force: boolean };
        expect(payload.force).toBe(false);
        forcePatchCalled = true;
        if (simulateNonFastForward) {
          return jsonResponse({ message: 'Update is not a fast forward' }, 422);
        }
        headCommitSha = payload.sha;
        baseTreeSha = 'tree_sha_2';
        return jsonResponse({ object: { sha: payload.sha } }, 200);
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    });

    const client = new GitHubRestClient({ pat: secretPat, fetchFn });
    const provider = new GitHubStorageProvider({
      owner: 'alice',
      repo: 'gitdb-store',
      branch: 'main',
      client,
    });

    const docPath = 'databases/app/collections/users/aa/507f1f77bcf86cd799439011.json';
    const idxPath = 'databases/app/indexes/new.json';

    const batchRes = await provider.applyBatch(
      [
        {
          kind: 'put',
          path: docPath,
          content: { _id: '507f1f77bcf86cd799439011', email: 'ada@example.com' },
          precondition: { kind: 'absent' },
        },
        {
          kind: 'put',
          path: idxPath,
          content: { _id: '507f1f77bcf86cd799439011' },
          precondition: { kind: 'absent' },
        },
        {
          kind: 'delete',
          path: 'databases/app/indexes/old.json',
          expectedRevision: 'old_idx_sha',
        },
      ],
      { commitMessage: 'atomic create + swap' }
    );

    expect(forcePatchCalled).toBe(true);
    expect(batchRes.commitSha).toBe('commit_sha_2');
    expect(batchRes.revisions[docPath]).toBeDefined();
    expect(batchRes.revisions[idxPath]).toBeDefined();
    expect(batchRes.deletedPaths).toEqual(['databases/app/indexes/old.json']);
    expect(files.has('databases/app/indexes/old.json')).toBe(false);

    // Precondition failure aborts before creating blobs or advancing HEAD
    const blobCallsBeforeFail = blobs.size;
    await expect(
      provider.applyBatch([
        { kind: 'put', path: docPath, content: { a: 1 }, precondition: { kind: 'absent' } },
      ])
    ).rejects.toBeInstanceOf(ConflictError);
    expect(blobs.size).toBe(blobCallsBeforeFail);

    // Non-fast-forward ref update maps cleanly to ConflictError
    simulateNonFastForward = true;
    await expect(
      provider.applyBatch([
        {
          kind: 'put',
          path: 'databases/app/indexes/other.json',
          content: { a: 2 },
          precondition: { kind: 'absent' },
        },
      ])
    ).rejects.toBeInstanceOf(ConflictError);
  });
});
