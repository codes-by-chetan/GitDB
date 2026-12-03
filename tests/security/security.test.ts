import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';

class SecurityTestGitHubMock {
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
    const path = new URL(req.url ?? '/', this.baseUrl).pathname;
    const method = req.method ?? 'GET';

    if (path === '/user' && method === 'GET') {
      this.send(res, 200, { login: 'sec-user' });
      return;
    }

    const repoMatch = /^\/repos\/([^/]+)\/([^/]+)$/.exec(path);
    if (repoMatch && method === 'GET') {
      const r = this.repos.get(`${repoMatch[1]}/${repoMatch[2]}`);
      if (!r) {
        this.send(res, 404, { message: 'Not Found' });
        return;
      }
      this.send(res, 200, {
        name: r.name,
        full_name: `${r.owner}/${r.name}`,
        private: r.private,
        default_branch: 'main',
        owner: { login: r.owner },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    const contentsMatch = /^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/.exec(path);
    if (contentsMatch) {
      const r = this.repos.get(`${contentsMatch[1]}/${contentsMatch[2]}`);
      if (!r) {
        this.send(res, 404, { message: 'Not Found' });
        return;
      }
      const fp = contentsMatch[3]!.split('/').map(decodeURIComponent).join('/');
      if (method === 'GET') {
        const f = r.files.get(fp);
        if (!f) {
          this.send(res, 404, { message: 'Not Found' });
          return;
        }
        this.send(res, 200, {
          type: 'file',
          sha: f.sha,
          path: fp,
          content: f.contentBase64,
          encoding: 'base64',
        });
        return;
      }
      if (method === 'PUT') {
        const body = await this.readJson(req);
        this.seq++;
        this.commitSeq++;
        const sha = this.seq.toString(16).padStart(40, 'b');
        const cSha = this.commitSeq.toString(16).padStart(40, 'c');
        r.files.set(fp, {
          sha,
          contentBase64: typeof body['content'] === 'string' ? body['content'] : '',
        });
        this.send(res, 201, {
          content: { sha },
          commit: { sha: cSha, tree: { sha: cSha } },
        });
        return;
      }
    }

    this.send(res, 404, { message: 'Not Found' });
  }
}

describe('Security Controls Suite (TASK-057)', () => {
  const gh = new SecurityTestGitHubMock();
  const pat = 'github_pat_top_secret_value_0001';
  const encKeyHex = randomBytes(32).toString('hex');

  beforeAll(async () => {
    await gh.start();
    gh.repos.set('alice/public-repo', {
      owner: 'alice',
      name: 'public-repo',
      private: false,
      files: new Map(),
    });
    gh.repos.set('alice/private-vault', {
      owner: 'alice',
      name: 'private-vault',
      private: true,
      files: new Map(),
    });
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('enforces auth, CSRF, bootstrap single-use, scope isolation, public repo block, and payload sanitization', async () => {
    let bootstrapToken = '';
    const { app, runtime } = createGitDBApp({
      bodyLimitBytes: 1024,
      runtimeOptions: {
        encryptionKeyRaw: encKeyHex,
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
        onBootstrapTokenGenerated: (tok) => {
          bootstrapToken = tok;
        },
      },
    });
    await runtime.initializeFromEnvironment();

    // 1. Unauthenticated /admin/* access denied (except login/session)
    expect((await app.inject({ method: 'GET', url: '/admin/logs' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/admin/api-keys' })).statusCode).toBe(401);

    // 2. Authenticate bootstrap
    const login = await app.inject({
      method: 'POST',
      url: '/admin/login',
      payload: { bootstrapToken },
    });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const csrf = login.json<{ csrfToken: string }>().csrfToken;

    // 3. CSRF enforcement on mutating admin routes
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
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/admin/github/verify',
          headers: { cookie, 'x-csrf-token': 'invalid-csrf' },
          payload: { pat },
        })
      ).statusCode
    ).toBe(401);

    // 4. Reject path traversal in owner/repo setup
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/admin/setup',
          headers: { cookie, 'x-csrf-token': csrf },
          payload: {
            pat,
            owner: '../evil',
            repo: 'private-vault',
            adminPassword: 'StrongPassword123!',
          },
        })
      ).statusCode
    ).toBe(422);

    // 5. Reject public repository persistence cleanly without writing any files
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/admin/setup',
          headers: { cookie, 'x-csrf-token': csrf },
          payload: {
            pat,
            owner: 'alice',
            repo: 'public-repo',
            adminPassword: 'StrongPassword123!',
          },
        })
      ).statusCode
    ).toBe(403);
    expect(gh.repos.get('alice/public-repo')!.files.size).toBe(0);

    // 6. Setup private repo -> consumes bootstrap token forever
    const setupOk = await app.inject({
      method: 'POST',
      url: '/admin/setup',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: {
        pat,
        owner: 'alice',
        repo: 'private-vault',
        adminUsername: 'admin',
        adminPassword: 'StrongPassword123!',
      },
    });
    expect(setupOk.statusCode).toBe(200);

    // Replay bootstrap token fails after setup
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/admin/login',
          payload: { bootstrapToken },
        })
      ).statusCode
    ).toBe(401);

    // Verify encrypted secrets & auth file in GitHub never store plaintext PAT or encryption key
    for (const [path, file] of gh.repos.get('alice/private-vault')!.files.entries()) {
      const decoded = Buffer.from(file.contentBase64, 'base64').toString('utf8');
      expect(decoded).not.toContain(pat);
      expect(decoded).not.toContain(encKeyHex);
      expect(decoded).not.toContain('StrongPassword123!');
      if (path === '.gitdb/secrets.enc.json') {
        expect(decoded).toContain('aes-256-gcm');
      }
    }

    // 7. Scoped API key cannot escalate scopes or cross into unauthorized collections
    const { plaintextKey: readOnlyOrdersKey } = await runtime.createApiKey({
      name: 'readonly-orders',
      scopes: ['documents:read'],
      collections: ['orders'],
    });

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/collections/orders/documents',
          headers: { authorization: `Bearer ${readOnlyOrdersKey}` },
          payload: { total: 10 },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/collections/users/documents/507f1f77bcf86cd799439011',
          headers: { authorization: `Bearer ${readOnlyOrdersKey}` },
        })
      ).statusCode
    ).toBe(403);

    // 8. Prototype pollution, path traversal, and oversized payloads fail safely
    const { plaintextKey: writerKey } = await runtime.createApiKey({
      name: 'writer',
      scopes: ['documents:write', 'documents:read'],
    });

    for (const maliciousJson of [
      '{"__proto__":{"polluted":true}}',
      '{"nested":{"constructor":{"prototype":{"x":1}}}}',
      '{"prototype":{"x":1}}',
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/users/documents',
        headers: {
          authorization: `Bearer ${writerKey}`,
          'content-type': 'application/json',
        },
        payload: maliciousJson,
      });
      expect(res.statusCode).toBe(422);
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    }

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/collections/..%2Fetc/documents/507f1f77bcf86cd799439011',
          headers: { authorization: `Bearer ${writerKey}` },
        })
      ).statusCode
    ).toBe(422);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/collections/users/documents',
          headers: {
            authorization: `Bearer ${writerKey}`,
            'content-type': 'application/json',
          },
          payload: JSON.stringify({ data: 'A'.repeat(2048) }),
        })
      ).statusCode
    ).toBe(413);

    // 9. Verify zero sensitive strings leaked anywhere in Admin logs or metrics
    const adminCookie = String(setupOk.headers['set-cookie']).split(';')[0]!;
    const logs = await app.inject({
      method: 'GET',
      url: '/admin/logs',
      headers: { cookie: adminCookie },
    });
    expect(logs.body).not.toContain(pat);
    expect(logs.body).not.toContain(encKeyHex);
    expect(logs.body).not.toContain(writerKey);

    await app.close();
  });
});
