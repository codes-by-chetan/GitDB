import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';

class NetworkMockGitHub {
  public readonly files = new Map<string, { sha: string; contentBase64: string }>();
  private seq = 1;
  private commitSeq = 1;
  private server = createServer((req, res) => {
    void this.handle(req, res);
  });
  public baseUrl = '';

  public seedFile(path: string, json: unknown): void {
    const contentBase64 = Buffer.from(JSON.stringify(json, null, 2) + '\n', 'utf8').toString(
      'base64'
    );
    this.seq += 1;
    this.files.set(path, {
      sha: this.seq.toString(16).padStart(40, 'e'),
      contentBase64,
    });
  }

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

    if (path === '/repos/alice/net-store' && method === 'GET') {
      this.send(res, 200, {
        name: 'net-store',
        full_name: 'alice/net-store',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/net-store/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.commitSeq.toString(16).padStart(40, 'c') } });
      return;
    }

    const commitMatch = /^\/repos\/alice\/net-store\/git\/commits\/(.+)$/.exec(path);
    if (commitMatch && method === 'GET') {
      this.send(res, 200, {
        sha: commitMatch[1],
        tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') },
      });
      return;
    }

    const treeMatch = /^\/repos\/alice\/net-store\/git\/trees\/(.+)$/.exec(path);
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

    const contentsMatch = /^\/repos\/alice\/net-store\/contents\/(.+)$/.exec(path);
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

describe('Fastify edge IP Allowlist, Proxy Anti-Spoof & Admin ACL Guard (US-032)', () => {
  const gh = new NetworkMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('enforces edge allowlist, blocks spoofed X-Forwarded-For, prevents self-lockout, and hydrates rules across restarts', async () => {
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
        pat: 'github_pat_net_acl_test_token_1234',
        owner: 'alice',
        repo: 'net-store',
        adminUsername: 'admin',
        adminPassword: 'NetworkAclPassword!1',
      },
    });
    expect(setupRes.statusCode).toBe(200);

    // Issue Data API key
    const keyRes = await app.inject({
      method: 'POST',
      url: '/admin/api-keys',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { name: 'net-client', scopes: ['collections:read', 'documents:read'] },
    });
    const apiKey = keyRes.json<{ plaintextKey: string }>().plaintextKey;

    // Inspect default ACL + caller IP
    const getNet = await app.inject({
      method: 'GET',
      url: '/admin/security/network',
      remoteAddress: '127.0.0.1',
      headers: { cookie },
    });
    expect(getNet.statusCode).toBe(200);
    expect(getNet.json<{ mode: string; detectedClientIp: string }>().mode).toBe('allow-all');
    expect(getNet.json<{ detectedClientIp: string }>().detectedClientIp).toBe('127.0.0.1');

    // Add trusted proxy + corporate subnet for Data API, then switch to allowlist
    const addProxySubnet = await app.inject({
      method: 'POST',
      url: '/admin/security/network/rules',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        cidr: '198.51.100.0/24',
        scope: 'data-api',
        comment: 'Production VPC',
      },
    });
    expect(addProxySubnet.statusCode).toBe(201);

    const enableAllowlist = await app.inject({
      method: 'PUT',
      url: '/admin/security/network/settings',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        mode: 'allowlist',
        trustedProxyCidrs: ['10.50.0.0/16'],
      },
    });
    expect(enableAllowlist.statusCode).toBe(200);

    // Attempting to delete loopback rule while connected from 127.0.0.1 triggers anti-self-lockout guard!
    const delLoopback = await app.inject({
      method: 'DELETE',
      url: '/admin/security/network/rules/default-loopback-v4',
      remoteAddress: '127.0.0.1',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(delLoopback.statusCode).toBe(409);
    expect(delLoopback.body).toContain('SELF_LOCKOUT_PREVENTED');

    // Non-allowlisted direct IP is blocked at edge 403 IP_NOT_ALLOWLISTED even with valid API key
    const blockedDirect = await app.inject({
      method: 'GET',
      url: '/api/v1/collections',
      remoteAddress: '203.0.113.77',
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(blockedDirect.statusCode).toBe(403);
    expect(blockedDirect.json<{ error: { code: string } }>().error.code).toBe('IP_NOT_ALLOWLISTED');

    // Anti-spoof: untrusted socket trying to spoof X-Forwarded-For: 127.0.0.1 is STILL blocked!
    const spoofedAttempt = await app.inject({
      method: 'GET',
      url: '/api/v1/collections',
      remoteAddress: '203.0.113.77',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'x-forwarded-for': '127.0.0.1',
      },
    });
    expect(spoofedAttempt.statusCode).toBe(403);

    // Container /health/live stays reachable for health probes
    const liveProbe = await app.inject({
      method: 'GET',
      url: '/health/live',
      remoteAddress: '172.17.0.1',
    });
    expect(liveProbe.statusCode).toBe(200);

    // Trusted proxy socket forwarding allowlisted client IP succeeds!
    const viaTrustedProxy = await app.inject({
      method: 'GET',
      url: '/api/v1/collections',
      remoteAddress: '10.50.1.9',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'x-forwarded-for': '198.51.100.42',
      },
    });
    expect(viaTrustedProxy.statusCode).toBe(200);

    // Verify data-api-only rule is blocked on /admin/*
    const apiOnlyBlockedAdmin = await app.inject({
      method: 'GET',
      url: '/admin/session',
      remoteAddress: '10.50.1.9',
      headers: { 'x-forwarded-for': '198.51.100.42' },
    });
    expect(apiOnlyBlockedAdmin.statusCode).toBe(403);

    await app.close();

    // Verify cold-start hydration of .gitdb/security-network.json enforces allowlist immediately + bypass works!
    const { app: restartedApp, runtime: restartedRuntime } = createGitDBApp({
      runtimeOptions: {
        envPat: 'github_pat_net_acl_test_token_1234',
        envOwner: 'alice',
        envRepo: 'net-store',
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
      },
    });
    await restartedRuntime.initializeFromEnvironment();
    const blockedAfterRestart = await restartedApp.inject({
      method: 'GET',
      url: '/api/v1/collections',
      remoteAddress: '203.0.113.77',
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(blockedAfterRestart.statusCode).toBe(403);
    await restartedApp.close();

    // Emergency escape hatch GITDB_DISABLE_IP_ALLOWLIST=1 / disableIpAllowlist bypasses block cleanly
    const { app: bypassApp, runtime: bypassRuntime } = createGitDBApp({
      runtimeOptions: {
        envPat: 'github_pat_net_acl_test_token_1234',
        envOwner: 'alice',
        envRepo: 'net-store',
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
        disableIpAllowlist: true,
      },
    });
    await bypassRuntime.initializeFromEnvironment();
    const bypassedReq = await bypassApp.inject({
      method: 'GET',
      url: '/api/v1/collections',
      remoteAddress: '203.0.113.77',
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(bypassedReq.statusCode).toBe(200);
    await bypassApp.close();
  });
});
