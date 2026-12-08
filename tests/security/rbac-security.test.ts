import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';
import { GitDB } from '../../packages/client/src/index.js';

class RbacMockGitHub {
  public readonly files = new Map<string, { sha: string; contentBase64: string }>();
  private seq = 1;
  private commitSeq = 1;
  private server = createServer((req, res) => {
    void this.handle(req, res);
  });
  public baseUrl = '';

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
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  }

  private async readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.baseUrl);
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/user' && method === 'GET') {
      this.send(res, 200, { login: 'alice' });
      return;
    }

    if (path === '/repos/alice/rbac-store' && method === 'GET') {
      this.send(res, 200, {
        name: 'rbac-store',
        full_name: 'alice/rbac-store',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/rbac-store/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.commitSeq.toString(16).padStart(40, 'c') } });
      return;
    }

    const commitMatch = /^\/repos\/alice\/rbac-store\/git\/commits\/(.+)$/.exec(path);
    if (commitMatch && method === 'GET') {
      this.send(res, 200, {
        sha: commitMatch[1],
        tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') },
      });
      return;
    }

    const treeMatch = /^\/repos\/alice\/rbac-store\/git\/trees\/(.+)$/.exec(path);
    if (treeMatch && method === 'GET') {
      const rootSha = this.commitSeq.toString(16).padStart(40, 'f');
      const shaToDir = new Map<string, string>([[rootSha, '']]);
      for (const f of this.files.keys()) {
        const parts = f.split('/');
        for (let i = 1; i < parts.length; i++) {
          const d = parts.slice(0, i).join('/');
          shaToDir.set(createHash('sha1').update(d).digest('hex'), d);
        }
      }
      const targetDir = shaToDir.get(treeMatch[1]!) ?? '';
      const prefix = targetDir ? `${targetDir}/` : '';
      const tree: Array<{ path: string; type: 'blob' | 'tree'; sha: string }> = [];
      const seen = new Set<string>();
      for (const [f, rec] of this.files.entries()) {
        if (!f.startsWith(prefix)) continue;
        const rel = f.slice(prefix.length);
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
      this.send(res, 200, { sha: treeMatch[1], truncated: false, tree });
      return;
    }

    const contentsMatch = /^\/repos\/alice\/rbac-store\/contents\/(.+)$/.exec(path);
    if (contentsMatch) {
      const filePath = contentsMatch[1]!.split('/').map(decodeURIComponent).join('/');
      if (method === 'GET') {
        const exact = this.files.get(filePath);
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
        const entries = Array.from(this.files.entries())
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
        const existing = this.files.get(filePath);
        const expected = typeof body['sha'] === 'string' ? body['sha'] : undefined;
        if (!expected && existing) {
          this.send(res, 422, { message: 'File already exists' });
          return;
        }
        if (expected && existing?.sha !== expected) {
          this.send(res, 409, { message: 'SHA mismatch' });
          return;
        }
        this.seq += 1;
        this.commitSeq += 1;
        const newSha = this.seq.toString(16).padStart(40, 'b');
        const cSha = this.commitSeq.toString(16).padStart(40, 'c');
        this.files.set(filePath, {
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

describe('Database Users, Custom Roles RBAC & Security Enforcement (US-031)', () => {
  const gh = new RbacMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('enforces per-database/collection RBAC, Basic & Bearer token auth, client 401 refresh, and v2 persistence', async () => {
    let bootstrapToken = '';
    const { app, runtime } = createGitDBApp({
      runtimeOptions: {
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
        encryptionKeyRaw: Buffer.alloc(32, 0x42).toString('hex'),
        onBootstrapTokenGenerated: (tok) => {
          bootstrapToken = tok;
        },
      },
    });
    await runtime.initializeFromEnvironment();
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });

    try {
      const bootLogin = await app.inject({
        method: 'POST',
        url: '/admin/login',
        payload: { bootstrapToken },
      });
      let cookie = String(bootLogin.headers['set-cookie']).split(';')[0]!;
      let csrfToken = bootLogin.json<{ csrfToken: string }>().csrfToken;

      const setupRes = await app.inject({
        method: 'POST',
        url: '/admin/setup',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          pat: 'github_pat_rbac_security_test_1234',
          owner: 'alice',
          repo: 'rbac-store',
          adminUsername: 'admin',
          adminPassword: 'RbacAdminPassword!1',
        },
      });
      expect(setupRes.statusCode).toBe(200);
      if (setupRes.headers['set-cookie']) {
        cookie = String(setupRes.headers['set-cookie']).split(';')[0]!;
      }
      csrfToken = setupRes.json<{ csrfToken?: string }>().csrfToken ?? csrfToken;

      // Admin routes require session + CSRF
      const noAuthAdmin = await app.inject({ method: 'GET', url: '/admin/security/users' });
      expect(noAuthAdmin.statusCode).toBe(401);

      const noCsrfPost = await app.inject({
        method: 'POST',
        url: '/admin/security/users',
        headers: { cookie },
        payload: {
          username: 'bad',
          password: 'Password!1',
          roles: [{ role: 'read', db: 'default' }],
        },
      });
      expect(noCsrfPost.statusCode).toBe(401);

      // Seed databases & collections
      const mkDb = await app.inject({
        method: 'POST',
        url: '/admin/databases',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { name: 'analytics' },
      });
      expect(mkDb.statusCode).toBe(201);

      const mkOrders = await app.inject({
        method: 'POST',
        url: '/admin/collections',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { collection: 'orders' },
      });
      expect(mkOrders.statusCode).toBe(201);

      const mkSecrets = await app.inject({
        method: 'POST',
        url: '/admin/collections',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { collection: 'secrets' },
      });
      expect(mkSecrets.statusCode).toBe(201);

      const mkEvents = await app.inject({
        method: 'POST',
        url: '/admin/databases/analytics/collections',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { collection: 'events' },
      });
      expect(mkEvents.statusCode).toBe(201);

      // Create custom role scoped strictly to default.orders + reject cyclic role
      const customRoleRes = await app.inject({
        method: 'POST',
        url: '/admin/security/roles',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          role: 'ordersOnly',
          db: 'default',
          privileges: [
            {
              resource: { db: 'default', collection: 'orders' },
              actions: ['find', 'insert', 'listCollections'],
            },
          ],
        },
      });
      expect(customRoleRes.statusCode).toBe(201);

      const cycleRes = await app.inject({
        method: 'POST',
        url: '/admin/security/roles',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          role: 'cycleRole',
          db: 'default',
          privileges: [],
          inheritedRoles: [{ role: 'cycleRole', db: 'default' }],
        },
      });
      expect(cycleRes.statusCode).toBe(422);

      // Create DB users and ensure passwordHash is never returned
      const readerRes = await app.inject({
        method: 'POST',
        url: '/admin/security/users',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          username: 'reader_u',
          password: 'ReaderUserPass!1',
          roles: [{ role: 'read', db: 'default' }],
        },
      });
      expect(readerRes.statusCode).toBe(201);
      expect(JSON.stringify(readerRes.json())).not.toContain('passwordHash');

      await app.inject({
        method: 'POST',
        url: '/admin/security/users',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          username: 'analytics_u',
          password: 'AnalyticsUserPass!1',
          authDatabase: 'analytics',
          roles: [{ role: 'readWrite', db: 'analytics' }],
        },
      });

      const ordersBotRes = await app.inject({
        method: 'POST',
        url: '/admin/security/users',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          username: 'orders_bot',
          password: 'OrdersBotPass!1',
          roles: [{ role: 'ordersOnly', db: 'default' }],
        },
      });
      const ordersBotId = ordersBotRes.json<{ user: { id: string } }>().user.id;

      await app.inject({
        method: 'POST',
        url: '/admin/security/users',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          username: 'cluster_op',
          password: 'ClusterOpPass!1',
          authDatabase: 'admin',
          roles: [{ role: 'clusterAdmin', db: 'admin' }],
        },
      });

      const listUsersRes = await app.inject({
        method: 'GET',
        url: '/admin/security/users',
        headers: { cookie },
      });
      expect(listUsersRes.statusCode).toBe(200);
      expect(listUsersRes.json<{ users: unknown[] }>().users).toHaveLength(4);
      expect(JSON.stringify(listUsersRes.json())).not.toContain('passwordHash');

      // Missing credentials or forged token -> 401
      expect(
        (await app.inject({ method: 'GET', url: '/api/v1/collections/orders/documents' }))
          .statusCode
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/collections/orders/documents',
            headers: { authorization: 'Bearer gitdb_usr.eyJ2IjoxfQ.forged' },
          })
        ).statusCode
      ).toBe(401);

      // Bad password on /api/v1/auth/token -> 401
      const badTok = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/token',
        payload: { username: 'reader_u', password: 'WrongPassword!' },
      });
      expect(badTok.statusCode).toBe(401);

      // Valid token for reader_u -> can read default, blocked (403) from writing or accessing analytics
      const readerTokRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/token',
        payload: { username: 'reader_u', password: 'ReaderUserPass!1' },
      });
      expect(readerTokRes.statusCode).toBe(200);
      const readerTok = readerTokRes.json<{ accessToken: string }>().accessToken;
      expect(readerTok.startsWith('gitdb_usr.')).toBe(true);

      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/collections/orders/documents',
            headers: { authorization: `Bearer ${readerTok}` },
          })
        ).statusCode
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/collections/orders/documents',
            headers: { authorization: `Bearer ${readerTok}` },
            payload: { item: 'forbidden' },
          })
        ).statusCode
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/databases/analytics/collections/events/documents',
            headers: { authorization: `Bearer ${readerTok}` },
          })
        ).statusCode
      ).toBe(403);

      // analytics_u isolated strictly to analytics db + visible db filtering
      const analyticsBasic = Buffer.from('analytics_u:AnalyticsUserPass!1').toString('base64');
      const dbsRes = await app.inject({
        method: 'GET',
        url: '/api/v1/databases',
        headers: {
          authorization: `Basic ${analyticsBasic}`,
          'x-gitdb-auth-database': 'analytics',
        },
      });
      expect(dbsRes.statusCode).toBe(200);
      expect(
        dbsRes.json<{ databases: Array<{ name: string }> }>().databases.map((d) => d.name)
      ).toEqual(['analytics']);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/databases/analytics/collections/events/documents',
            headers: {
              authorization: `Basic ${analyticsBasic}`,
              'x-gitdb-auth-database': 'analytics',
            },
            payload: { event: 'click' },
          })
        ).statusCode
      ).toBe(201);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/collections/orders/documents',
            headers: {
              authorization: `Basic ${analyticsBasic}`,
              'x-gitdb-auth-database': 'analytics',
            },
          })
        ).statusCode
      ).toBe(403);

      // Collection-scoped orders_bot sees only orders, can insert into orders, gets 403 on secrets
      const ordersTok = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/token',
          payload: { username: 'orders_bot', password: 'OrdersBotPass!1' },
        })
      ).json<{ accessToken: string }>().accessToken;

      const ordersColList = await app.inject({
        method: 'GET',
        url: '/api/v1/collections',
        headers: { authorization: `Bearer ${ordersTok}` },
      });
      expect(
        ordersColList
          .json<{ collections: Array<{ name: string }> }>()
          .collections.map((c) => c.name)
      ).toEqual(['orders']);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/collections/orders/documents',
            headers: { authorization: `Bearer ${ordersTok}` },
            payload: { sku: 'item-1' },
          })
        ).statusCode
      ).toBe(201);

      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/collections/secrets/documents',
            headers: { authorization: `Bearer ${ordersTok}` },
          })
        ).statusCode
      ).toBe(403);

      // Disabling orders_bot invalidates already-issued bearer token immediately
      await app.inject({
        method: 'PATCH',
        url: `/admin/security/users/${ordersBotId}`,
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { disabled: true },
      });
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/collections/orders/documents',
            headers: { authorization: `Bearer ${ordersTok}` },
          })
        ).statusCode
      ).toBe(401);

      // @gitdb/client DB user auth + transparent 401 token refresh
      let injectedOne401 = false;
      const client = new GitDB({
        endpoint: addr,
        auth: {
          username: 'cluster_op',
          password: 'ClusterOpPass!1',
          authDatabase: 'admin',
        },
        fetchFn: async (input, init) => {
          const urlStr =
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (!injectedOne401 && urlStr.includes('/documents')) {
            injectedOne401 = true;
            return new Response(
              JSON.stringify({
                error: { code: 'UNAUTHORIZED', message: 'Expired test token', retryable: false },
              }),
              { status: 401, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return fetch(input, init);
        },
      });

      const Note = client.model('notes', new Schema({ body: { type: String, required: true } }));
      await Note.syncSchema();
      const createdNote = await Note.create({ body: 'client-rbac-ok' });
      expect(injectedOne401).toBe(true);
      expect(createdNote.document.body).toBe('client-rbac-ok');

      // Verify roles listing & full CRUD update/delete on a temporary user and custom role
      const rolesListRes = await app.inject({
        method: 'GET',
        url: '/admin/security/roles',
        headers: { cookie },
      });
      expect(rolesListRes.statusCode).toBe(200);
      expect(
        rolesListRes
          .json<{ builtInRoles: Array<{ role: string }> }>()
          .builtInRoles.some((r) => r.role === 'readWrite')
      ).toBe(true);

      const tempRoleRes = await app.inject({
        method: 'PUT',
        url: '/admin/security/roles/default/tempViewer',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          privileges: [{ resource: { db: 'default', collection: 'orders' }, actions: ['find'] }],
        },
      });
      expect(tempRoleRes.statusCode).toBe(200);

      const tempUserRes = await app.inject({
        method: 'POST',
        url: '/admin/security/users',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          username: 'temp_u',
          password: 'TempUserPass!1',
          roles: [{ role: 'tempViewer', db: 'default' }],
        },
      });
      expect(tempUserRes.statusCode).toBe(201);
      const tempUserId = tempUserRes.json<{ user: { id: string } }>().user.id;

      const delTempUser = await app.inject({
        method: 'DELETE',
        url: `/admin/security/users/${tempUserId}`,
        headers: { cookie, 'x-csrf-token': csrfToken },
      });
      expect(delTempUser.statusCode).toBe(200);

      const delTempRole = await app.inject({
        method: 'DELETE',
        url: '/admin/security/roles/default/tempViewer',
        headers: { cookie, 'x-csrf-token': csrfToken },
      });
      expect(delTempRole.statusCode).toBe(200);

      // API key creation preserves DB users & custom roles, and v2 auth survives restart hydration
      const apiKeyRes = await app.inject({
        method: 'POST',
        url: '/admin/api-keys',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { name: 'backup-key', scopes: ['collections:read'] },
      });
      expect(apiKeyRes.statusCode).toBe(201);
    } finally {
      await app.close();
    }

    // Rehydrate cold server from persisted .gitdb/auth.json v2 in MockGitHub
    const restartApp = createGitDBApp({
      runtimeOptions: {
        envPat: 'github_pat_rbac_security_test_1234',
        envOwner: 'alice',
        envRepo: 'rbac-store',
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
        encryptionKeyRaw: Buffer.alloc(32, 0x42).toString('hex'),
      },
    });
    await restartApp.runtime.initializeFromEnvironment();
    try {
      expect(restartApp.runtime.listDbUsers().length).toBe(4);
      expect(restartApp.runtime.listDbRoles().customRoles.map((r) => r.role)).toEqual([
        'ordersOnly',
      ]);
      const tokAfterRestart = await restartApp.app.inject({
        method: 'POST',
        url: '/api/v1/auth/token',
        payload: { username: 'reader_u', password: 'ReaderUserPass!1' },
      });
      expect(tokAfterRestart.statusCode).toBe(200);
    } finally {
      await restartApp.app.close();
    }
  });
});
