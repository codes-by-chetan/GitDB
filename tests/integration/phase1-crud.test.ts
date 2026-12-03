import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Schema } from '@gitdb/schema';
import { createGitDBApp } from '../../apps/server/src/app.js';

interface MockBlobRecord {
  sha: string;
  contentBase64: string;
}

class LocalMockGitHubServer {
  private server = createServer((req, res) => void this.handle(req, res));
  public baseUrl = '';
  private seq = 1;
  private commitSeq = 1;

  public readonly repos = new Map<
    string,
    {
      owner: string;
      name: string;
      private: boolean;
      defaultBranch: string;
      files: Map<string, MockBlobRecord>;
      forceConflictOnce: boolean;
      forceLeakErrorOnce: boolean;
    }
  >();

  public async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server.address();
        if (addr && typeof addr === 'object') {
          this.baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  }

  public async stop(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  public seedRepo(owner: string, name: string, isPrivate: boolean): void {
    this.repos.set(`${owner}/${name}`, {
      owner,
      name,
      private: isPrivate,
      defaultBranch: 'main',
      files: new Map(),
      forceConflictOnce: false,
      forceLeakErrorOnce: false,
    });
  }

  private nextBlobSha(): string {
    this.seq++;
    return this.seq.toString(16).padStart(40, 'b');
  }

  private nextCommitSha(): string {
    this.commitSeq++;
    return this.commitSeq.toString(16).padStart(40, 'c');
  }

  private async readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  }

  private sendJson(res: ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, {
      'content-type': 'application/json',
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': '4999',
      'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
    });
    res.end(JSON.stringify(payload));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.baseUrl);
    const path = url.pathname;
    const method = req.method ?? 'GET';

    // /repos/:owner/:repo
    const repoMatch = /^\/repos\/([^/]+)\/([^/]+)$/.exec(path);
    if (repoMatch && method === 'GET') {
      const key = `${decodeURIComponent(repoMatch[1]!)}/${decodeURIComponent(repoMatch[2]!)}`;
      const repo = this.repos.get(key);
      if (!repo) {
        this.sendJson(res, 404, { message: 'Not Found' });
        return;
      }
      this.sendJson(res, 200, {
        name: repo.name,
        full_name: `${repo.owner}/${repo.name}`,
        private: repo.private,
        default_branch: repo.defaultBranch,
        owner: { login: repo.owner },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    // /repos/:owner/:repo/branches/:branch
    const branchMatch = /^\/repos\/([^/]+)\/([^/]+)\/branches\/([^/]+)$/.exec(path);
    if (branchMatch && method === 'GET') {
      const key = `${decodeURIComponent(branchMatch[1]!)}/${decodeURIComponent(branchMatch[2]!)}`;
      const repo = this.repos.get(key);
      if (!repo) {
        this.sendJson(res, 404, { message: 'Not Found' });
        return;
      }
      this.sendJson(res, 200, { name: repo.defaultBranch });
      return;
    }

    // /repos/:owner/:repo/git/ref/heads/:branch
    const refMatch = /^\/repos\/([^/]+)\/([^/]+)\/git\/ref\/heads\/(.+)$/.exec(path);
    if (refMatch && method === 'GET') {
      this.sendJson(res, 200, { object: { sha: this.commitSeq.toString(16).padStart(40, 'c') } });
      return;
    }

    // /repos/:owner/:repo/git/commits/:sha
    const commitMatch = /^\/repos\/([^/]+)\/([^/]+)\/git\/commits\/([^/]+)$/.exec(path);
    if (commitMatch && method === 'GET') {
      this.sendJson(res, 200, {
        sha: commitMatch[3],
        tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') },
      });
      return;
    }

    // /repos/:owner/:repo/git/trees/:sha
    const treeMatch = /^\/repos\/([^/]+)\/([^/]+)\/git\/trees\/([^/]+)$/.exec(path);
    if (treeMatch && method === 'GET') {
      const key = `${decodeURIComponent(treeMatch[1]!)}/${decodeURIComponent(treeMatch[2]!)}`;
      const repo = this.repos.get(key);
      if (!repo) {
        this.sendJson(res, 404, { message: 'Not Found' });
        return;
      }

      const shaToDir = new Map<string, string>();
      const rootSha = this.commitSeq.toString(16).padStart(40, 'f');
      shaToDir.set(rootSha, '');
      for (const filePath of repo.files.keys()) {
        const parts = filePath.split('/');
        for (let i = 1; i < parts.length; i++) {
          const dir = parts.slice(0, i).join('/');
          shaToDir.set(createHash('sha1').update(dir).digest('hex'), dir);
        }
      }

      const requestedSha = treeMatch[3]!;
      const targetDir = shaToDir.get(requestedSha);
      if (targetDir === undefined) {
        this.sendJson(res, 404, { message: 'Tree Not Found' });
        return;
      }

      const recursive = url.searchParams.get('recursive') === '1';
      const dirPrefix = targetDir === '' ? '' : `${targetDir}/`;
      const treeEntries: Array<{ path: string; type: 'blob' | 'tree'; sha: string }> = [];
      const seen = new Set<string>();

      for (const [filePath, rec] of repo.files.entries()) {
        if (!filePath.startsWith(dirPrefix)) continue;
        const rel = filePath.slice(dirPrefix.length);
        if (recursive) {
          treeEntries.push({ path: rel, type: 'blob', sha: rec.sha });
          const parts = rel.split('/');
          for (let i = 1; i < parts.length; i++) {
            const subRel = parts.slice(0, i).join('/');
            const fullSub = `${dirPrefix}${subRel}`;
            if (!seen.has(fullSub)) {
              seen.add(fullSub);
              treeEntries.push({
                path: subRel,
                type: 'tree',
                sha: createHash('sha1').update(fullSub).digest('hex'),
              });
            }
          }
        } else {
          const slashIdx = rel.indexOf('/');
          if (slashIdx < 0) {
            treeEntries.push({ path: rel, type: 'blob', sha: rec.sha });
          } else {
            const childDirName = rel.slice(0, slashIdx);
            const fullSub = `${dirPrefix}${childDirName}`;
            if (!seen.has(fullSub)) {
              seen.add(fullSub);
              treeEntries.push({
                path: childDirName,
                type: 'tree',
                sha: createHash('sha1').update(fullSub).digest('hex'),
              });
            }
          }
        }
      }

      this.sendJson(res, 200, {
        sha: requestedSha,
        truncated: false,
        tree: treeEntries,
      });
      return;
    }

    // /repos/:owner/:repo/contents/*
    const contentsMatch = /^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/.exec(path);
    if (contentsMatch) {
      const key = `${decodeURIComponent(contentsMatch[1]!)}/${decodeURIComponent(contentsMatch[2]!)}`;
      const repo = this.repos.get(key);
      if (!repo) {
        this.sendJson(res, 404, { message: 'Not Found' });
        return;
      }

      if (repo.forceLeakErrorOnce && method === 'PUT') {
        repo.forceLeakErrorOnce = false;
        const authHeader = req.headers.authorization ?? '';
        this.sendJson(res, 502, {
          message: `Upstream failure while authenticating with ${authHeader}`,
        });
        return;
      }

      const filePath = contentsMatch[3]!.split('/').map(decodeURIComponent).join('/');

      if (method === 'GET') {
        const exact = repo.files.get(filePath);
        if (exact) {
          this.sendJson(res, 200, {
            type: 'file',
            sha: exact.sha,
            path: filePath,
            content: exact.contentBase64,
            encoding: 'base64',
          });
          return;
        }
        // Directory listing for `.gitdb/schemas`
        const prefix = `${filePath.replace(/\/+$/, '')}/`;
        const dirEntries = Array.from(repo.files.entries())
          .filter(([p]) => p.startsWith(prefix))
          .map(([p, rec]) => ({ type: 'file', sha: rec.sha, path: p }));
        if (dirEntries.length === 0) {
          this.sendJson(res, 404, { message: 'Not Found' });
          return;
        }
        this.sendJson(res, 200, dirEntries);
        return;
      }

      if (method === 'PUT') {
        if (repo.forceConflictOnce) {
          repo.forceConflictOnce = false;
          this.sendJson(res, 409, { message: 'Conflict on branch head' });
          return;
        }
        const body = await this.readJsonBody(req);
        const existing = repo.files.get(filePath);
        const expectedSha = typeof body['sha'] === 'string' ? body['sha'] : undefined;

        if (!expectedSha && existing) {
          this.sendJson(res, 422, { message: 'Invalid request: "sha" wasn\'t supplied.' });
          return;
        }
        if (expectedSha && existing?.sha !== expectedSha) {
          this.sendJson(res, 409, { message: `${filePath} does not match ${expectedSha}` });
          return;
        }

        const newSha = this.nextBlobSha();
        const commitSha = this.nextCommitSha();
        repo.files.set(filePath, {
          sha: newSha,
          contentBase64: typeof body['content'] === 'string' ? body['content'] : '',
        });
        this.sendJson(res, existing ? 200 : 201, {
          content: { sha: newSha },
          commit: { sha: commitSha, tree: { sha: commitSha.replace(/c$/, 'f') } },
        });
        return;
      }

      if (method === 'DELETE') {
        const body = await this.readJsonBody(req);
        const existing = repo.files.get(filePath);
        const expectedSha = typeof body['sha'] === 'string' ? body['sha'] : undefined;
        if (!existing || existing.sha !== expectedSha) {
          this.sendJson(res, 409, { message: 'Conflict during delete' });
          return;
        }
        repo.files.delete(filePath);
        const commitSha = this.nextCommitSha();
        this.sendJson(res, 200, {
          commit: { sha: commitSha, tree: { sha: commitSha.replace(/c$/, 'f') } },
        });
        return;
      }
    }

    this.sendJson(res, 404, { message: `Unhandled mock route ${method} ${path}` });
  }
}

describe('Phase 1 E2E CRUD, Cold-Start Hydration & Ephemeral Recovery', () => {
  const mockGitHub = new LocalMockGitHubServer();
  const encryptionKeyHex = randomBytes(32).toString('hex');
  const testPat = 'github_pat_mock_1234567890_secret_token';

  beforeAll(async () => {
    await mockGitHub.start();
    mockGitHub.seedRepo('alice', 'gitdb-public', false);
    mockGitHub.seedRepo('alice', 'gitdb-private', true);
  });

  afterAll(async () => {
    await mockGitHub.stop();
  });

  it('completes cold-start hydration, full CRUD with ETag/If-Match, and ephemeral restart recovery', async () => {
    // Scenario A: Boot without GITDB_GITHUB_PAT
    let generatedBootstrapToken = '';
    const { app, runtime } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw: encryptionKeyHex,
        apiBaseUrl: mockGitHub.baseUrl,
        allowInsecureLocalhostTest: true,
        onBootstrapTokenGenerated: (tok) => {
          generatedBootstrapToken = tok;
        },
      },
    });
    await runtime.initializeFromEnvironment();

    expect((await app.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
    const readyBefore = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(readyBefore.statusCode).toBe(503);
    expect(readyBefore.json<{ lifecycleState: string }>().lifecycleState).toBe(
      'awaiting-github-setup'
    );

    // DB routes return 503 before setup
    expect((await app.inject({ method: 'GET', url: '/api/v1/collections' })).statusCode).toBe(503);

    // OpenAPI 3.1 endpoint works before hydration
    const specRes = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(specRes.statusCode).toBe(200);
    expect(specRes.json<{ openapi: string }>().openapi).toBe('3.1.0');

    // Bootstrap login works
    await expect(
      runtime.adminAuth.login({ bootstrapToken: generatedBootstrapToken })
    ).resolves.toMatchObject({ claims: { sub: 'bootstrap-admin' } });

    // Selecting a public repo is rejected cleanly without mutating repo
    await expect(
      runtime.connectAndHydrateRepository({
        pat: testPat,
        owner: 'alice',
        repo: 'gitdb-public',
      })
    ).rejects.toMatchObject({ httpStatus: 403 });
    expect(mockGitHub.repos.get('alice/gitdb-public')!.files.size).toBe(0);

    // Connect & initialize private repo
    const hydrated = await runtime.connectAndHydrateRepository({
      pat: testPat,
      owner: 'alice',
      repo: 'gitdb-private',
      initialAdmin: { username: 'admin', password: 'StrongAdminPassword!1' },
    });
    expect(hydrated.initializedFresh).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);

    // Save collection schema and issue scoped API keys
    await runtime.saveCollectionSchema(
      'users',
      new Schema({
        name: { type: String, required: true, minLength: 2 },
        role: { type: String, enum: ['member', 'admin'], default: 'member' },
      })
    );

    const { plaintextKey: fullKey } = await runtime.createApiKey({
      name: 'backend-app',
      scopes: ['collections:read', 'documents:read', 'documents:write', 'documents:delete'],
    });
    const { plaintextKey: restrictedKey } = await runtime.createApiKey({
      name: 'orders-only',
      scopes: ['collections:read', 'documents:read'],
      collections: ['orders'],
    });

    // Scenario C: Auth, collections, schema, CRUD, preconditions, conflict, redaction
    expect((await app.inject({ method: 'GET', url: '/api/v1/collections' })).statusCode).toBe(401);

    const collectionsRestricted = await app.inject({
      method: 'GET',
      url: '/api/v1/collections',
      headers: { authorization: `Bearer ${restrictedKey}` },
    });
    expect(collectionsRestricted.statusCode).toBe(200);
    expect(
      collectionsRestricted.json<{ collections: Array<{ name: string }> }>().collections
    ).toEqual([]);

    const collectionsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/collections',
      headers: { 'x-gitdb-api-key': fullKey },
    });
    expect(collectionsRes.statusCode).toBe(200);
    expect(
      collectionsRes.json<{ collections: Array<{ name: string; hasSchema: boolean }> }>()
        .collections
    ).toEqual([{ name: 'users', hasSchema: true }]);

    // Schema route & traversal guard
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/collections/users/schema',
          headers: { authorization: `Bearer ${fullKey}` },
        })
      ).statusCode
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/collections/..%2Fsecret/schema',
          headers: { authorization: `Bearer ${fullKey}` },
        })
      ).statusCode
    ).toBe(422);

    // POST create + Idempotency-Key coalescing
    const createRes1 = await app.inject({
      method: 'POST',
      url: '/api/v1/collections/users/documents',
      headers: {
        authorization: `Bearer ${fullKey}`,
        'idempotency-key': 'create-ada-1',
      },
      payload: { name: 'Ada Lovelace' },
    });
    expect(createRes1.statusCode).toBe(201);
    const createdBody = createRes1.json<{
      document: { _id: string; name: string; role: string };
      revision: string;
    }>();
    const docId = createdBody.document._id;
    const rev1 = createdBody.revision;
    expect(createRes1.headers['etag']).toBe(`"${rev1}"`);
    expect(createdBody.document.name).toBe('Ada Lovelace');
    expect(createdBody.document.role).toBe('member');

    // Schema validation error -> 422
    const invalidCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/collections/users/documents',
      headers: { authorization: `Bearer ${fullKey}` },
      payload: { name: 'Bad Role', role: 'superuser' },
    });
    expect(invalidCreate.statusCode).toBe(422);

    // GET document + ETag / If-None-Match 304
    const getRes = await app.inject({
      method: 'GET',
      url: `/api/v1/collections/users/documents/${docId}`,
      headers: { authorization: `Bearer ${fullKey}` },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.headers['etag']).toBe(`"${rev1}"`);

    const notModifiedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/collections/users/documents/${docId}`,
      headers: {
        authorization: `Bearer ${fullKey}`,
        'if-none-match': `"${rev1}"`,
      },
    });
    expect(notModifiedRes.statusCode).toBe(304);

    // PATCH without If-Match -> 412; stale -> 412; valid -> 200
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/collections/users/documents/${docId}`,
          headers: { authorization: `Bearer ${fullKey}` },
          payload: { role: 'admin' },
        })
      ).statusCode
    ).toBe(412);

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/collections/users/documents/${docId}`,
          headers: {
            authorization: `Bearer ${fullKey}`,
            'if-match': '"stale_sha"',
          },
          payload: { role: 'admin' },
        })
      ).statusCode
    ).toBe(412);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/collections/users/documents/${docId}`,
      headers: {
        authorization: `Bearer ${fullKey}`,
        'if-match': `"${rev1}"`,
      },
      payload: { role: 'admin' },
    });
    expect(patchRes.statusCode).toBe(200);
    const patchedBody = patchRes.json<{
      revision: string;
      document: { role: string };
    }>();
    const rev2 = patchedBody.revision;
    expect(rev2).not.toBe(rev1);
    expect(patchedBody.document.role).toBe('admin');

    // PUT replace
    const putRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/collections/users/documents/${docId}`,
      headers: {
        authorization: `Bearer ${fullKey}`,
        'if-match': `"${rev2}"`,
      },
      payload: { name: 'Ada King' },
    });
    expect(putRes.statusCode).toBe(200);
    const putBody = putRes.json<{ revision: string; document: { name: string } }>();
    const rev3 = putBody.revision;
    expect(putBody.document.name).toBe('Ada King');

    // Bounded list documents
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/collections/users/documents?limit=10',
      headers: { authorization: `Bearer ${fullKey}` },
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json<{ items: Array<{ _id: string }> }>();
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0]?._id).toBe(docId);

    // Concurrent GitHub 409 conflict & masked PAT in upstream failures
    mockGitHub.repos.get('alice/gitdb-private')!.forceConflictOnce = true;
    const conflictRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/collections/users/documents/${docId}`,
      headers: {
        authorization: `Bearer ${fullKey}`,
        'if-match': `"${rev3}"`,
      },
      payload: { role: 'admin' },
    });
    expect(conflictRes.statusCode).toBe(409);

    mockGitHub.repos.get('alice/gitdb-private')!.forceLeakErrorOnce = true;
    const maskedErrRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/collections/users/documents/${docId}`,
      headers: {
        authorization: `Bearer ${fullKey}`,
        'if-match': `"${rev3}"`,
      },
      payload: { role: 'admin' },
    });
    expect(maskedErrRes.statusCode).toBe(503);
    expect(maskedErrRes.body).not.toContain(testPat);

    await app.close();

    // Scenario B: Ephemeral server restart without local disk rehydrates schemas, API keys, and admin credentials
    const { app: app2, runtime: runtime2 } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw: encryptionKeyHex,
        apiBaseUrl: mockGitHub.baseUrl,
        allowInsecureLocalhostTest: true,
      },
    });
    await runtime2.initializeFromEnvironment();
    expect((await app2.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(503);

    await runtime2.connectAndHydrateRepository({
      pat: testPat,
      owner: 'alice',
      repo: 'gitdb-private',
    });
    expect((await app2.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);

    // Hydrated admin password from .gitdb/auth.json succeeds
    const adminLogin = await runtime2.adminAuth.login({
      username: 'admin',
      password: 'StrongAdminPassword!1',
    });
    expect(adminLogin.claims.sub).toBe('admin');

    // Previously issued API key authenticates against restarted server and reads persisted doc
    const reloadedDoc = await app2.inject({
      method: 'GET',
      url: `/api/v1/collections/users/documents/${docId}`,
      headers: { authorization: `Bearer ${fullKey}` },
    });
    expect(reloadedDoc.statusCode).toBe(200);
    const reloadedBody = reloadedDoc.json<{
      document: { name: string };
      revision: string;
    }>();
    expect(reloadedBody.document.name).toBe('Ada King');
    expect(reloadedBody.revision).toBe(rev3);

    // Delete works on restarted server too
    const delRes = await app2.inject({
      method: 'DELETE',
      url: `/api/v1/collections/users/documents/${docId}`,
      headers: {
        authorization: `Bearer ${fullKey}`,
        'if-match': `"${rev3}"`,
      },
    });
    expect(delRes.statusCode).toBe(200);

    expect(
      (
        await app2.inject({
          method: 'GET',
          url: `/api/v1/collections/users/documents/${docId}`,
          headers: { authorization: `Bearer ${fullKey}` },
        })
      ).statusCode
    ).toBe(404);

    await app2.close();
  });
});
