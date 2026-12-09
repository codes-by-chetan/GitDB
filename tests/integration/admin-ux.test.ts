import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';

function sha1Hex(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

interface MockStoredFile {
  sha: string;
  contentBase64: string;
}

class AdminUxMockGitHub {
  public files = new Map<string, MockStoredFile>();
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Map<string, MockStoredFile>>();
  private readonly commits = new Map<string, string>();
  private readonly subtreeLookup = new Map<string, { rootTreeSha: string; dir: string }>();
  private seq = 1;
  private commitSeq = 1;
  private headCommitSha = sha1Hex('admin-ux-c1');
  private headTreeSha = sha1Hex('admin-ux-t1');
  private server = createServer((req, res) => void this.handle(req, res));
  public baseUrl = '';

  constructor() {
    this.trees.set(this.headTreeSha, new Map());
    this.commits.set(this.headCommitSha, this.headTreeSha);
  }

  public async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server.address();
        if (addr && typeof addr === 'object') this.baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  }

  public async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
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
    if (path === '/repos/alice/admin-ux' && method === 'GET') {
      this.send(res, 200, {
        name: 'admin-ux',
        full_name: 'alice/admin-ux',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }
    if (path === '/repos/alice/admin-ux/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }
    if (path === '/repos/alice/admin-ux/git/refs/heads/main' && method === 'PATCH') {
      const body = await this.readJson(req);
      const nextCommitSha = typeof body['sha'] === 'string' ? body['sha'] : '';
      const nextTreeSha = this.commits.get(nextCommitSha);
      const nextTree = nextTreeSha ? this.trees.get(nextTreeSha) : undefined;
      if (!nextTreeSha || !nextTree) {
        this.send(res, 422, { message: 'Invalid commit SHA' });
        return;
      }
      this.headCommitSha = nextCommitSha;
      this.headTreeSha = nextTreeSha;
      this.files = new Map(nextTree);
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }
    if (path === '/repos/alice/admin-ux/git/blobs' && method === 'POST') {
      const body = await this.readJson(req);
      const content = typeof body['content'] === 'string' ? body['content'] : '';
      const encoding = typeof body['encoding'] === 'string' ? body['encoding'] : 'utf8';
      const contentBase64 =
        encoding === 'base64' ? content : Buffer.from(content, 'utf8').toString('base64');
      const blobSha = sha1Hex(`blob-${++this.seq}-${contentBase64}`);
      this.blobs.set(blobSha, contentBase64);
      this.send(res, 201, { sha: blobSha });
      return;
    }
    if (path === '/repos/alice/admin-ux/git/trees' && method === 'POST') {
      const body = await this.readJson(req);
      const baseTreeSha =
        typeof body['base_tree'] === 'string' ? body['base_tree'] : this.headTreeSha;
      const nextSnapshot = new Map(this.trees.get(baseTreeSha) ?? this.files);
      const entries = Array.isArray(body['tree'])
        ? (body['tree'] as Array<{ path: string; sha: string | null }>)
        : [];
      for (const entry of entries) {
        if (entry.sha === null) {
          nextSnapshot.delete(entry.path);
        } else {
          nextSnapshot.set(entry.path, {
            sha: entry.sha,
            contentBase64: this.blobs.get(entry.sha) ?? '',
          });
        }
      }
      const nextTreeSha = sha1Hex(`tree-${++this.commitSeq}`);
      this.trees.set(nextTreeSha, nextSnapshot);
      this.send(res, 201, { sha: nextTreeSha });
      return;
    }
    if (path === '/repos/alice/admin-ux/git/commits' && method === 'POST') {
      const body = await this.readJson(req);
      const treeSha = typeof body['tree'] === 'string' ? body['tree'] : '';
      const commitSha = sha1Hex(`commit-${++this.commitSeq}`);
      this.commits.set(commitSha, treeSha);
      this.send(res, 201, { sha: commitSha, tree: { sha: treeSha } });
      return;
    }
    const commitMatch = /^\/repos\/alice\/admin-ux\/git\/commits\/(.+)$/.exec(path);
    if (commitMatch && method === 'GET') {
      const treeSha = this.commits.get(commitMatch[1]!) ?? this.headTreeSha;
      this.send(res, 200, { sha: commitMatch[1], tree: { sha: treeSha } });
      return;
    }
    const treeGetMatch = /^\/repos\/alice\/admin-ux\/git\/trees\/(.+)$/.exec(path);
    if (treeGetMatch && method === 'GET') {
      const treeSha = treeGetMatch[1]!;
      const recursive = url.searchParams.get('recursive') === '1';
      let snapshot = this.trees.get(treeSha);
      let rootTreeSha = treeSha;
      let dir = '';
      if (!snapshot) {
        const sub = this.subtreeLookup.get(treeSha);
        if (sub) {
          snapshot = this.trees.get(sub.rootTreeSha);
          rootTreeSha = sub.rootTreeSha;
          dir = sub.dir;
        }
      }
      if (!snapshot) {
        this.send(res, 404, { message: 'Tree Not Found' });
        return;
      }

      const entries: Array<{ path: string; type: 'blob' | 'tree'; sha: string; size?: number }> =
        [];
      const seenDirs = new Set<string>();
      const prefix = dir ? `${dir}/` : '';

      for (const [filePath, rec] of snapshot.entries()) {
        if (!filePath.startsWith(prefix)) continue;
        const relPath = filePath.slice(prefix.length);
        if (!relPath) continue;
        if (recursive) {
          entries.push({
            path: relPath,
            type: 'blob',
            sha: rec.sha,
            size: Buffer.from(rec.contentBase64, 'base64').byteLength,
          });
        } else {
          const slash = relPath.indexOf('/');
          if (slash === -1) {
            entries.push({ path: relPath, type: 'blob', sha: rec.sha });
          } else {
            const subDir = relPath.slice(0, slash);
            if (!seenDirs.has(subDir)) {
              seenDirs.add(subDir);
              const fullSubDir = prefix ? `${prefix}${subDir}` : subDir;
              const subTreeSha = sha1Hex(`subtree:${rootTreeSha}:${fullSubDir}`);
              this.subtreeLookup.set(subTreeSha, { rootTreeSha, dir: fullSubDir });
              entries.push({ path: subDir, type: 'tree', sha: subTreeSha });
            }
          }
        }
      }
      this.send(res, 200, { sha: treeSha, tree: entries, truncated: false });
      return;
    }

    const contentsMatch = /^\/repos\/alice\/admin-ux\/contents\/(.+)$/.exec(path);
    if (contentsMatch) {
      const filePath = decodeURIComponent(contentsMatch[1]!);
      if (method === 'GET') {
        const file = this.files.get(filePath);
        if (!file) {
          this.send(res, 404, { message: 'Not Found' });
          return;
        }
        this.send(res, 200, {
          type: 'file',
          name: filePath.split('/').pop(),
          path: filePath,
          sha: file.sha,
          content: file.contentBase64,
          encoding: 'base64',
        });
        return;
      }
      if (method === 'PUT') {
        const body = await this.readJson(req);
        const contentBase64 = typeof body['content'] === 'string' ? body['content'] : '';
        const expected = typeof body['sha'] === 'string' ? body['sha'] : undefined;
        const existing = this.files.get(filePath);
        if (expected && existing?.sha !== expected) {
          this.send(res, 409, { message: 'SHA mismatch' });
          return;
        }
        const sha = sha1Hex(`${++this.seq}:${contentBase64}`);
        this.blobs.set(sha, contentBase64);
        this.files.set(filePath, { sha, contentBase64 });
        this.commitSeq += 1;
        this.headCommitSha = sha1Hex(`c-${this.commitSeq}`);
        this.headTreeSha = sha1Hex(`t-${this.commitSeq}`);
        this.trees.set(this.headTreeSha, new Map(this.files));
        this.commits.set(this.headCommitSha, this.headTreeSha);
        this.send(res, existing ? 200 : 201, {
          content: { sha, path: filePath },
          commit: { sha: this.headCommitSha, tree: { sha: this.headTreeSha } },
        });
        return;
      }
    }

    this.send(res, 404, { message: 'Not Found' });
  }
}

describe('Admin Studio Control Plane API Integration (TASK-112)', () => {
  const gh = new AdminUxMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('drives Databases schemaMode, Collection Mongo find + populate, Validate Audit, Index Dry-Run/Rebuild, DB Users/Roles & IP Allowlist UI endpoints', async () => {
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

    try {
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
          pat: 'github_pat_admin_ux_1234',
          owner: 'alice',
          repo: 'admin-ux',
          adminUsername: 'admin',
          adminPassword: 'AdminUxPassword!1',
        },
      });
      expect(setupRes.statusCode).toBe(200);

      // 1. Database creation & schemaMode toggle
      const createDbRes = await app.inject({
        method: 'POST',
        url: '/admin/databases',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { name: 'analytics', schemaMode: 'strict' },
      });
      expect(createDbRes.statusCode).toBe(201);
      expect(createDbRes.json<{ database: { schemaMode: string } }>().database.schemaMode).toBe(
        'strict'
      );

      const patchDbRes = await app.inject({
        method: 'PATCH',
        url: '/admin/databases/analytics',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { schemaMode: 'flex' },
      });
      expect(patchDbRes.statusCode).toBe(200);
      expect(patchDbRes.json<{ database: { schemaMode: string } }>().database.schemaMode).toBe(
        'flex'
      );

      // 2. Collections + Schemas v2 + Documents + /find with populate + /validate + /indexes/rebuild
      const authorsSchema = new Schema(
        {
          name: { type: String, required: true },
          email: { type: String, required: true, unique: true },
        },
        { strict: 'throw', timestamps: true }
      );
      const eventsSchema = new Schema(
        {
          kind: { type: String, required: true, index: true },
          authorId: {
            type: String,
            required: true,
            ref: 'authors',
            onDelete: 'restrict',
            index: true,
          },
        },
        { strict: 'throw', timestamps: true }
      );

      await app.inject({
        method: 'PUT',
        url: '/admin/databases/analytics/collections/authors/schema',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: authorsSchema.toSerializableSchema(),
      });
      await app.inject({
        method: 'PUT',
        url: '/admin/databases/analytics/collections/events/schema',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: eventsSchema.toSerializableSchema(),
      });

      const authorDoc = await app.inject({
        method: 'POST',
        url: '/admin/databases/analytics/collections/authors/documents',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { name: 'Ada', email: 'ada@analytics.local' },
      });
      expect(authorDoc.statusCode).toBe(201);
      const authorId = authorDoc.json<{ document: { _id: string } }>().document._id;

      const evDoc = await app.inject({
        method: 'POST',
        url: '/admin/databases/analytics/collections/events/documents',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { kind: 'signup', authorId },
      });
      expect(evDoc.statusCode).toBe(201);

      const adminFindRes = await app.inject({
        method: 'POST',
        url: '/admin/databases/analytics/collections/events/find',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { filter: { kind: 'signup' }, populate: ['authorId'] },
      });
      expect(adminFindRes.statusCode).toBe(200);
      const findPayload = adminFindRes.json<{
        items: Array<{ document: { authorId: { name: string } } }>;
      }>();
      expect(findPayload.items).toHaveLength(1);
      expect(findPayload.items[0]!.document.authorId.name).toBe('Ada');

      const adminCountRes = await app.inject({
        method: 'POST',
        url: '/admin/databases/analytics/collections/events/count',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { filter: { kind: 'signup' } },
      });
      expect(adminCountRes.statusCode).toBe(200);
      expect(adminCountRes.json<{ count: number }>().count).toBe(1);

      const validateRes = await app.inject({
        method: 'POST',
        url: '/admin/databases/analytics/collections/events/validate',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {},
      });
      expect(validateRes.statusCode).toBe(200);
      expect(validateRes.json<{ validCount: number; invalidCount: number }>().invalidCount).toBe(0);

      const rebuildDry = await app.inject({
        method: 'POST',
        url: '/admin/databases/analytics/collections/authors/indexes/rebuild?dryRun=true',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { dryRun: true },
      });
      expect(rebuildDry.statusCode).toBe(200);
      expect(
        rebuildDry.json<{ scannedDocuments: number; duplicates: unknown[] }>().duplicates
      ).toEqual([]);

      // 3. DB Users & Custom Roles management
      const rolesListRes = await app.inject({
        method: 'GET',
        url: '/admin/security/roles',
        headers: { cookie },
      });
      expect(rolesListRes.statusCode).toBe(200);
      const availableActions = rolesListRes.json<{ availableActions: string[] }>().availableActions;
      expect(availableActions).toContain('createUser');
      expect(availableActions).toContain('dropCollection');
      expect(availableActions).not.toContain('userAdmin');

      const customRoleRes = await app.inject({
        method: 'POST',
        url: '/admin/security/roles',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          role: 'manager',
          db: '*',
          privileges: [{ resource: { db: '*', collection: '*' }, actions: availableActions }],
        },
      });
      expect(customRoleRes.statusCode).toBe(201);

      const userCreateRes = await app.inject({
        method: 'POST',
        url: '/admin/security/users',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          username: 'analyst_1',
          password: 'Chetan@1234',
          authDatabase: 'analytics',
          roles: [{ role: 'manager', db: '*' }],
        },
      });
      expect(userCreateRes.statusCode).toBe(201);

      // 4. Network IP Allowlist workflow + self-lockout safeguard
      const netInit = await app.inject({
        method: 'GET',
        url: '/admin/security/network',
        headers: { cookie },
      });
      expect(netInit.statusCode).toBe(200);
      const clientIp = netInit.json<{ detectedClientIp: string }>().detectedClientIp;
      expect(clientIp).toBeTruthy();

      const enableAllowlist = await app.inject({
        method: 'PUT',
        url: '/admin/security/network/settings',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { mode: 'allowlist' },
      });
      expect(enableAllowlist.statusCode).toBe(200);
      expect(enableAllowlist.json<{ mode: string }>().mode).toBe('allowlist');

      // Deleting the active loopback rule triggers anti-self-lockout protection (409)
      const selfLockoutTry = await app.inject({
        method: 'DELETE',
        url: '/admin/security/network/rules/default-loopback-v4',
        headers: { cookie, 'x-csrf-token': csrfToken },
      });
      expect(selfLockoutTry.statusCode).toBe(409);

      const addSubnetRule = await app.inject({
        method: 'POST',
        url: '/admin/security/network/rules',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { cidr: '203.0.113.0/24', scope: 'data-api', comment: 'Office Subnet' },
      });
      expect(addSubnetRule.statusCode).toBe(201);
      expect(
        addSubnetRule
          .json<{ rules: Array<{ cidr: string }> }>()
          .rules.some((r) => r.cidr === '203.0.113.0/24')
      ).toBe(true);
    } finally {
      await app.close();
    }
  });
});
