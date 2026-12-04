import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../src/app.js';

class AdminMockGitHub {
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
      files: Map<string, { sha: string; contentBase64: string }>;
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
      files: new Map(),
    });
  }

  private async readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  }

  private send(res: ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.baseUrl);
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/user' && method === 'GET') {
      this.send(res, 200, { login: 'alice' });
      return;
    }

    if (path.startsWith('/user/repos') && method === 'GET') {
      const list = Array.from(this.repos.values()).map((r) => ({
        name: r.name,
        full_name: `${r.owner}/${r.name}`,
        private: r.private,
        default_branch: 'main',
        owner: { login: r.owner },
        permissions: { pull: true, push: true, admin: true },
      }));
      this.send(res, 200, list);
      return;
    }

    if (path === '/user/repos' && method === 'POST') {
      const body = await this.readJson(req);
      const repoName = typeof body['name'] === 'string' ? body['name'] : 'gitdb-data';
      this.seedRepo('alice', repoName, Boolean(body['private'] ?? true));
      this.send(res, 201, {
        name: repoName,
        full_name: `alice/${repoName}`,
        private: Boolean(body['private'] ?? true),
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    const repoMatch = /^\/repos\/([^/]+)\/([^/]+)$/.exec(path);
    if (repoMatch && method === 'GET') {
      const repo = this.repos.get(`${repoMatch[1]}/${repoMatch[2]}`);
      if (!repo) {
        this.send(res, 404, { message: 'Not Found' });
        return;
      }
      this.send(res, 200, {
        name: repo.name,
        full_name: `${repo.owner}/${repo.name}`,
        private: repo.private,
        default_branch: 'main',
        owner: { login: repo.owner },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    const refMatch = /^\/repos\/([^/]+)\/([^/]+)\/git\/ref\/heads\/(.+)$/.exec(path);
    if (refMatch && method === 'GET') {
      this.send(res, 200, { object: { sha: this.commitSeq.toString(16).padStart(40, 'c') } });
      return;
    }

    const commitMatch = /^\/repos\/([^/]+)\/([^/]+)\/git\/commits\/(.+)$/.exec(path);
    if (commitMatch && method === 'GET') {
      this.send(res, 200, {
        sha: commitMatch[3],
        tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') },
      });
      return;
    }

    const treeMatch = /^\/repos\/([^/]+)\/([^/]+)\/git\/trees\/(.+)$/.exec(path);
    if (treeMatch && method === 'GET') {
      const repo = this.repos.get(`${treeMatch[1]}/${treeMatch[2]}`);
      if (!repo) {
        this.send(res, 404, { message: 'Not Found' });
        return;
      }
      const rootSha = this.commitSeq.toString(16).padStart(40, 'f');
      const shaToDir = new Map<string, string>([[rootSha, '']]);
      for (const f of repo.files.keys()) {
        const parts = f.split('/');
        for (let i = 1; i < parts.length; i++) {
          const d = parts.slice(0, i).join('/');
          shaToDir.set(createHash('sha1').update(d).digest('hex'), d);
        }
      }
      const targetDir = shaToDir.get(treeMatch[3]!) ?? '';
      const prefix = targetDir ? `${targetDir}/` : '';
      const recursive = url.searchParams.get('recursive') === '1';
      const tree: Array<{ path: string; type: 'blob' | 'tree'; sha: string }> = [];
      const seen = new Set<string>();
      for (const [f, rec] of repo.files.entries()) {
        if (!f.startsWith(prefix)) continue;
        const rel = f.slice(prefix.length);
        if (recursive) {
          tree.push({ path: rel, type: 'blob', sha: rec.sha });
          continue;
        }
        const slash = rel.indexOf('/');
        if (slash < 0) {
          tree.push({ path: rel, type: 'blob', sha: rec.sha });
        } else {
          const sub = rel.slice(0, slash);
          const fullSub = `${prefix}${sub}`;
          if (!seen.has(fullSub)) {
            seen.add(fullSub);
            tree.push({
              path: sub,
              type: 'tree',
              sha: createHash('sha1').update(fullSub).digest('hex'),
            });
          }
        }
      }
      this.send(res, 200, { sha: treeMatch[3], truncated: false, tree });
      return;
    }

    const contentsMatch = /^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/.exec(path);
    if (contentsMatch) {
      const repo = this.repos.get(`${contentsMatch[1]}/${contentsMatch[2]}`);
      if (!repo) {
        this.send(res, 404, { message: 'Not Found' });
        return;
      }
      const filePath = contentsMatch[3]!.split('/').map(decodeURIComponent).join('/');
      if (method === 'GET') {
        const exact = repo.files.get(filePath);
        if (exact) {
          this.send(res, 200, {
            type: 'file',
            sha: exact.sha,
            path: filePath,
            content: exact.contentBase64,
            encoding: 'base64',
          });
          return;
        }
        const prefix = `${filePath.replace(/\/+$/, '')}/`;
        const entries = Array.from(repo.files.entries())
          .filter(([p]) => p.startsWith(prefix))
          .map(([p, rec]) => ({ type: 'file', sha: rec.sha, path: p }));
        if (entries.length === 0) {
          this.send(res, 404, { message: 'Not Found' });
          return;
        }
        this.send(res, 200, entries);
        return;
      }
      if (method === 'PUT') {
        const body = await this.readJson(req);
        const existing = repo.files.get(filePath);
        const expected = typeof body['sha'] === 'string' ? body['sha'] : undefined;
        if (expected && existing?.sha !== expected) {
          this.send(res, 409, { message: 'SHA mismatch' });
          return;
        }
        this.seq++;
        this.commitSeq++;
        const newSha = this.seq.toString(16).padStart(40, 'b');
        const cSha = this.commitSeq.toString(16).padStart(40, 'c');
        repo.files.set(filePath, {
          sha: newSha,
          contentBase64: typeof body['content'] === 'string' ? body['content'] : '',
        });
        this.send(res, existing ? 200 : 201, {
          content: { sha: newSha },
          commit: { sha: cSha, tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') } },
        });
        return;
      }
    }

    this.send(res, 404, { message: 'Not Found' });
  }
}

describe('Admin Control-Plane Routes (US-009)', () => {
  const gh = new AdminMockGitHub();
  const pat = 'github_pat_admin_route_secret_1234';

  beforeAll(async () => {
    await gh.start();
    gh.seedRepo('alice', 'public-site', false);
    gh.seedRepo('alice', 'gitdb-store', true);
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('handles bootstrap setup, CSRF guards, schemas, scoped keys, and memory profile tuning', async () => {
    let bootstrapToken = '';
    const { app, runtime } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw: randomBytes(32).toString('hex'),
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
        onBootstrapTokenGenerated: (tok) => {
          bootstrapToken = tok;
        },
      },
    });
    await runtime.initializeFromEnvironment();

    // Session reports unauthenticated before login
    const sessBefore = await app.inject({ method: 'GET', url: '/admin/session' });
    expect(sessBefore.statusCode).toBe(200);
    expect(sessBefore.json<{ authenticated: boolean }>().authenticated).toBe(false);

    // Protected admin endpoints reject unauthenticated callers
    expect((await app.inject({ method: 'GET', url: '/admin/system/memory' })).statusCode).toBe(401);

    // Bootstrap login sets HttpOnly cookie and returns CSRF token
    const loginRes = await app.inject({
      method: 'POST',
      url: '/admin/login',
      payload: { bootstrapToken },
    });
    expect(loginRes.statusCode).toBe(200);
    const setCookieHeader = loginRes.headers['set-cookie'];
    const rawCookie = Array.isArray(setCookieHeader)
      ? setCookieHeader[0]!
      : String(setCookieHeader);
    let cookie = rawCookie.split(';')[0]!;
    let csrfToken = loginRes.json<{ csrfToken: string }>().csrfToken;

    // Mutation without X-CSRF-Token fails 401
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/admin/github/verify',
          headers: { cookie },
          payload: { pat },
        })
      ).statusCode
    ).toBe(401);

    // Verify PAT masks token cleanly
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/admin/github/verify',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { pat },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.body).not.toContain(pat);
    expect(verifyRes.json<{ maskedPat: string; login: string }>().login).toBe('alice');

    // Public repo blocked with 403
    const publicSetupRes = await app.inject({
      method: 'POST',
      url: '/admin/setup',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        owner: 'alice',
        repo: 'public-site',
        adminPassword: 'AdminStrongPassword!1',
      },
    });
    expect(publicSetupRes.statusCode).toBe(403);

    // Setup against private repo hydrates cleanly
    const setupRes = await app.inject({
      method: 'POST',
      url: '/admin/setup',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        owner: 'alice',
        repo: 'gitdb-store',
        adminUsername: 'admin',
        adminPassword: 'AdminStrongPassword!1',
      },
    });
    expect(setupRes.statusCode).toBe(200);
    const setupSetCookie = setupRes.headers['set-cookie'];
    if (setupSetCookie) {
      cookie = (Array.isArray(setupSetCookie) ? setupSetCookie[0]! : String(setupSetCookie)).split(
        ';'
      )[0]!;
    }
    csrfToken = setupRes.json<{ csrfToken: string }>().csrfToken;
    expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);

    // Schema creation enforces validation immediately on /api/v1
    const createColRes = await app.inject({
      method: 'POST',
      url: '/admin/collections',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        collection: 'notes',
        schema: {
          version: 1,
          strict: 'throw',
          timestamps: true,
          fields: {
            title: { type: 'string', required: true, minLength: 3 },
          },
        },
      },
    });
    expect(createColRes.statusCode).toBe(201);

    // Issue API key -> plaintext shown once, omitted from GET list, works on /api/v1, stops on revoke
    const createKeyRes = await app.inject({
      method: 'POST',
      url: '/admin/api-keys',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { name: 'notes-writer', scopes: ['documents:write', 'documents:read'] },
    });
    expect(createKeyRes.statusCode).toBe(201);
    const keyPayload = createKeyRes.json<{
      key: { id: string };
      plaintextKey: string;
    }>();
    expect(keyPayload.plaintextKey).toMatch(/^gdb_live_/);

    const listKeysRes = await app.inject({
      method: 'GET',
      url: '/admin/api-keys',
      headers: { cookie },
    });
    expect(listKeysRes.body).not.toContain(keyPayload.plaintextKey);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/collections/notes/documents',
          headers: { authorization: `Bearer ${keyPayload.plaintextKey}` },
          payload: { title: 'Hi' }, // fails minLength: 3
        })
      ).statusCode
    ).toBe(422);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/collections/notes/documents',
          headers: { authorization: `Bearer ${keyPayload.plaintextKey}` },
          payload: { title: 'Valid Note' },
        })
      ).statusCode
    ).toBe(201);

    await app.inject({
      method: 'POST',
      url: `/admin/api-keys/${keyPayload.key.id}/revoke`,
      headers: { cookie, 'x-csrf-token': csrfToken },
    });

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/collections/notes/documents',
          headers: { authorization: `Bearer ${keyPayload.plaintextKey}` },
          payload: { title: 'After Revoke' },
        })
      ).statusCode
    ).toBe(401);

    // Memory settings validate floor bounds and accept valid custom caps (800 / 2042)
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/admin/settings/memory',
          headers: { cookie, 'x-csrf-token': csrfToken },
          payload: { mode: 'capped', userCapMb: 32 },
        })
      ).statusCode
    ).toBe(422);

    const validMemRes = await app.inject({
      method: 'PUT',
      url: '/admin/settings/memory',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { mode: 'capped', userCapMb: 800 },
    });
    expect(validMemRes.statusCode).toBe(200);
    expect(
      validMemRes.json<{ settings: { memory: { userCapMb: number } } }>().settings.memory.userCapMb
    ).toBe(800);

    // Storage status reports github-api active and preflight returns structured report
    const storageRes = await app.inject({
      method: 'GET',
      url: '/admin/storage/status',
      headers: { cookie },
    });
    expect(storageRes.statusCode).toBe(200);
    const storageJson = storageRes.json<{ activeMode: string; localGitAvailable: boolean }>();
    expect(storageJson.activeMode).toBe('github-api');
    expect(storageJson.localGitAvailable).toBe(true);

    const preflightRes = await app.inject({
      method: 'POST',
      url: '/admin/storage/local-git/preflight',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(preflightRes.statusCode).toBe(200);
    const preflightJson = preflightRes.json<{
      targetMode: string;
      eligible: boolean;
      checks: Record<string, { ok: boolean; summary: string }>;
    }>();
    expect(preflightJson.targetMode).toBe('local-git');
    expect(typeof preflightJson.eligible).toBe('boolean');
    expect(preflightJson.checks['gitCli']).toBeDefined();
    expect(preflightJson.checks['repositoryAccess']).toBeDefined();

    // Logs redact secrets cleanly
    const logsRes = await app.inject({
      method: 'GET',
      url: '/admin/logs',
      headers: { cookie },
    });
    expect(logsRes.statusCode).toBe(200);
    expect(logsRes.body).not.toContain(pat);
    expect(logsRes.body).not.toContain(keyPayload.plaintextKey);

    await app.close();
  });

  it('defaults owner from authenticated PAT when createPrivateRepo is true and returns clear missing-field errors', async () => {
    let bootstrapToken = '';
    const { app, runtime } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw: randomBytes(32).toString('hex'),
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
        onBootstrapTokenGenerated: (tok) => {
          bootstrapToken = tok;
        },
      },
    });
    await runtime.initializeFromEnvironment();

    const loginRes = await app.inject({
      method: 'POST',
      url: '/admin/login',
      payload: { bootstrapToken },
    });
    const cookie = String(loginRes.headers['set-cookie']).split(';')[0]!;
    const csrfToken = loginRes.json<{ csrfToken: string }>().csrfToken;

    const missingRepoRes = await app.inject({
      method: 'POST',
      url: '/admin/setup',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        pat,
        owner: '',
        repo: '',
        createPrivateRepo: true,
        adminPassword: 'AdminStrongPassword!1',
      },
    });
    expect(missingRepoRes.statusCode).toBe(422);
    expect(missingRepoRes.json<{ error: { message: string } }>().error.message).toBe(
      'GitHub repository is required.'
    );

    const createRepoSetup = await app.inject({
      method: 'POST',
      url: '/admin/setup',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        pat,
        owner: '',
        repo: 'brand-new-gitdb-store',
        createPrivateRepo: true,
        adminUsername: 'admin',
        adminPassword: 'AdminStrongPassword!1',
      },
    });
    expect(createRepoSetup.statusCode).toBe(200);
    expect(createRepoSetup.json<{ hydrated: { repository: string } }>().hydrated.repository).toBe(
      'alice/brand-new-gitdb-store'
    );

    await app.close();
  });

  it('auto-hydrates admin account on restart from GITDB_GITHUB_REPO=owner/repo without GITDB_GITHUB_OWNER', async () => {
    gh.seedRepo('alice', 'env-restart-store', true);
    let bootstrapToken = '';
    const { app: firstApp, runtime: firstRuntime } = createGitDBApp({
      runtimeOptions: {
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
        onBootstrapTokenGenerated: (tok) => {
          bootstrapToken = tok;
        },
      },
    });
    await firstRuntime.initializeFromEnvironment();

    const bootLogin = await firstApp.inject({
      method: 'POST',
      url: '/admin/login',
      payload: { bootstrapToken },
    });
    const cookie = String(bootLogin.headers['set-cookie']).split(';')[0]!;
    const csrfToken = bootLogin.json<{ csrfToken: string }>().csrfToken;

    const setupRes = await firstApp.inject({
      method: 'POST',
      url: '/admin/setup',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        pat,
        owner: 'alice',
        repo: 'env-restart-store',
        adminUsername: 'admin',
        adminPassword: 'RestartStrongPassword!1',
      },
    });
    expect(setupRes.statusCode).toBe(200);
    await firstApp.close();

    // Simulate server restart using .env.example style envRepo ("owner/repo") with no envOwner or encryption key
    const { app: restartedApp, runtime: restartedRuntime } = createGitDBApp({
      runtimeOptions: {
        envPat: pat,
        envRepo: 'alice/env-restart-store',
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
      },
    });
    await restartedRuntime.initializeFromEnvironment();

    const sessionRes = await restartedApp.inject({ method: 'GET', url: '/admin/session' });
    expect(sessionRes.statusCode).toBe(200);
    expect(
      sessionRes.json<{
        setupState: {
          lifecycleState: string;
          isBootstrapActive: boolean;
          needsAdminPassword: boolean;
        };
      }>().setupState
    ).toMatchObject({
      lifecycleState: 'ready',
      isBootstrapActive: false,
      needsAdminPassword: false,
    });

    const pwdLoginRes = await restartedApp.inject({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin', password: 'RestartStrongPassword!1' },
    });
    expect(pwdLoginRes.statusCode).toBe(200);
    expect(pwdLoginRes.json<{ authenticated: boolean; user: string }>().user).toBe('admin');

    await restartedApp.close();
  });

  it('supports listing/creating logical databases and database-scoped admin collections & documents', async () => {
    gh.seedRepo('alice', 'admin-db-explorer', true);
    let bootstrapToken = '';
    const { app, runtime } = createGitDBApp({
      runtimeOptions: {
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
        onBootstrapTokenGenerated: (tok) => {
          bootstrapToken = tok;
        },
      },
    });
    await runtime.initializeFromEnvironment();

    const bootLogin = await app.inject({
      method: 'POST',
      url: '/admin/login',
      payload: { bootstrapToken },
    });
    const cookie = String(bootLogin.headers['set-cookie']).split(';')[0]!;
    const csrfToken = bootLogin.json<{ csrfToken: string }>().csrfToken;

    const setupRes = await app.inject({
      method: 'POST',
      url: '/admin/setup',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        pat,
        owner: 'alice',
        repo: 'admin-db-explorer',
        adminUsername: 'admin',
        adminPassword: 'DbExplorerPassword!1',
      },
    });
    expect(setupRes.statusCode).toBe(200);

    const listDbs = await app.inject({
      method: 'GET',
      url: '/admin/databases',
      headers: { cookie },
    });
    expect(listDbs.statusCode).toBe(200);
    expect(
      listDbs.json<{ databases: Array<{ name: string }> }>().databases.map((d) => d.name)
    ).toContain('default');

    const createDb = await app.inject({
      method: 'POST',
      url: '/admin/databases',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { name: 'billing' },
    });
    expect(createDb.statusCode).toBe(201);

    const createCol = await app.inject({
      method: 'POST',
      url: '/admin/databases/billing/collections',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { collection: 'invoices' },
    });
    expect(createCol.statusCode).toBe(201);

    const createDoc = await app.inject({
      method: 'POST',
      url: '/admin/databases/billing/collections/invoices/documents',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { totalCents: 4900, status: 'paid' },
    });
    expect(createDoc.statusCode).toBe(201);
    const createdId = String(createDoc.json<{ document: { _id: string } }>().document._id);

    const listDocs = await app.inject({
      method: 'GET',
      url: '/admin/databases/billing/collections/invoices/documents',
      headers: { cookie },
    });
    expect(listDocs.statusCode).toBe(200);
    const items = listDocs.json<{ items: Array<{ _id: string; path: string }> }>().items;
    expect(items).toHaveLength(1);
    expect(items[0]?._id).toBe(createdId);
    expect(items[0]?.path).toMatch(/^databases\/billing\/collections\/invoices\//);

    const defaultCols = await app.inject({
      method: 'GET',
      url: '/admin/databases/default/collections',
      headers: { cookie },
    });
    expect(defaultCols.statusCode).toBe(200);
    expect(defaultCols.json<{ collections: Array<{ name: string }> }>().collections).toEqual([]);

    await app.close();
  });
});
