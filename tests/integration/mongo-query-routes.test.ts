import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';

function sha1Hex(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

interface StoredMockFile {
  sha: string;
  contentBase64: string;
}

class QueryMockGitHub {
  public files = new Map<string, StoredMockFile>();
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Map<string, StoredMockFile>>();
  private readonly commits = new Map<string, string>();
  private readonly subtreeLookup = new Map<string, { rootTreeSha: string; dir: string }>();
  private seq = 1;
  private commitSeq = 1;
  private headCommitSha = sha1Hex('mq-commit-1');
  private headTreeSha = sha1Hex('mq-tree-1');

  private server = createServer((req, res) => {
    void this.handle(req, res);
  });
  public baseUrl = '';

  constructor() {
    this.trees.set(this.headTreeSha, new Map());
    this.commits.set(this.headCommitSha, this.headTreeSha);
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

    if (path === '/repos/alice/mq-store' && method === 'GET') {
      this.send(res, 200, {
        name: 'mq-store',
        full_name: 'alice/mq-store',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/mq-store/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }

    if (path === '/repos/alice/mq-store/git/refs/heads/main' && method === 'PATCH') {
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

    if (path === '/repos/alice/mq-store/git/blobs' && method === 'POST') {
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

    if (path === '/repos/alice/mq-store/git/trees' && method === 'POST') {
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

    if (path === '/repos/alice/mq-store/git/commits' && method === 'POST') {
      const body = await this.readJson(req);
      const treeSha = typeof body['tree'] === 'string' ? body['tree'] : '';
      const commitSha = sha1Hex(`commit-${++this.commitSeq}`);
      this.commits.set(commitSha, treeSha);
      this.send(res, 201, { sha: commitSha, tree: { sha: treeSha } });
      return;
    }

    const commitGetMatch = /^\/repos\/alice\/mq-store\/git\/commits\/(.+)$/.exec(path);
    if (commitGetMatch && method === 'GET') {
      const treeSha = this.commits.get(commitGetMatch[1]!) ?? this.headTreeSha;
      this.send(res, 200, { sha: commitGetMatch[1], tree: { sha: treeSha } });
      return;
    }

    const treeGetMatch = /^\/repos\/alice\/mq-store\/git\/trees\/(.+)$/.exec(path);
    if (treeGetMatch && method === 'GET') {
      const treeSha = treeGetMatch[1]!;
      const recursive = url.searchParams.get('recursive') === '1';
      let snapshot = this.trees.get(treeSha);
      let dir = '';
      if (!snapshot) {
        const sub = this.subtreeLookup.get(treeSha);
        if (sub) {
          snapshot = this.trees.get(sub.rootTreeSha);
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
              const subTreeSha = sha1Hex(`subtree:${treeSha}:${fullSubDir}`);
              this.subtreeLookup.set(subTreeSha, { rootTreeSha: treeSha, dir: fullSubDir });
              entries.push({ path: subDir, type: 'tree', sha: subTreeSha });
            }
          }
        }
      }
      this.send(res, 200, { sha: treeSha, tree: entries, truncated: false });
      return;
    }

    const contentsMatch = /^\/repos\/alice\/mq-store\/contents\/(.+)$/.exec(path);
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
        if (!expected && existing) {
          this.send(res, 422, { message: 'Already exists' });
          return;
        }
        const sha = sha1Hex(`${++this.seq}:${contentBase64}`);
        this.blobs.set(sha, contentBase64);
        this.files.set(filePath, { sha, contentBase64 });
        this.commitSeq += 1;
        const cSha = sha1Hex(`commit-${this.commitSeq}`);
        const tSha = sha1Hex(`tree-${this.commitSeq}`);
        this.trees.set(tSha, new Map(this.files));
        this.commits.set(cSha, tSha);
        this.headCommitSha = cSha;
        this.headTreeSha = tSha;
        this.send(res, existing ? 200 : 201, {
          content: { sha, path: filePath },
          commit: { sha: cSha, tree: { sha: tSha } },
        });
        return;
      }

      if (method === 'DELETE') {
        const body = await this.readJson(req);
        const existing = this.files.get(filePath);
        const expected = typeof body['sha'] === 'string' ? body['sha'] : undefined;
        if (!existing) {
          this.send(res, 404, { message: 'Not Found' });
          return;
        }
        if (expected && existing.sha !== expected) {
          this.send(res, 409, { message: 'SHA mismatch' });
          return;
        }
        this.files.delete(filePath);
        this.commitSeq += 1;
        const cSha = sha1Hex(`commit-${this.commitSeq}`);
        const tSha = sha1Hex(`tree-${this.commitSeq}`);
        this.trees.set(tSha, new Map(this.files));
        this.commits.set(cSha, tSha);
        this.headCommitSha = cSha;
        this.headTreeSha = tSha;
        this.send(res, 200, { commit: { sha: cSha, tree: { sha: tSha } } });
        return;
      }
    }

    this.send(res, 404, { message: 'Not Found' });
  }
}

describe('Mongo REST Query, Bulk Mutation & OpenAPI Routes (TASK-098)', () => {
  const gh = new QueryMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('serves POST /find, /count, /insert-many, /update-one, /find-one-and-update, /update-many, /delete-one, /delete-many & updates OpenAPI', async () => {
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
          pat: 'github_pat_mq_test_1234',
          owner: 'alice',
          repo: 'mq-store',
          adminUsername: 'admin',
          adminPassword: 'MqRoutesPassword!1',
        },
      });
      expect(setupRes.statusCode).toBe(200);

      const keyRes = await app.inject({
        method: 'POST',
        url: '/admin/api-keys',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          name: 'mq-key',
          scopes: [
            'collections:read',
            'schemas:write',
            'documents:read',
            'documents:write',
            'documents:delete',
          ],
        },
      });
      const apiKey = keyRes.json<{ plaintextKey: string }>().plaintextKey;

      const dbRes = await app.inject({
        method: 'POST',
        url: '/admin/databases',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: { name: 'analytics' },
      });
      expect(dbRes.statusCode).toBe(201);

      const ordersSchema = new Schema(
        {
          sku: { type: String, required: true, unique: true },
          tier: { type: String, required: true, index: true },
          qty: { type: Number, required: true },
        },
        { strict: 'strip', timestamps: true }
      );
      const schemaRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/databases/analytics/collections/orders/schema',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          strategy: 'update',
          schema: ordersSchema.toSerializableSchema(),
        },
      });
      expect([200, 201]).toContain(schemaRes.statusCode);

      const insRes = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/analytics/collections/orders/insert-many',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          documents: [
            { sku: 'A-1', tier: 'pro', qty: 5 },
            { sku: 'B-2', tier: 'pro', qty: 20 },
            { sku: 'C-3', tier: 'free', qty: 10 },
          ],
        },
      });
      expect(insRes.statusCode).toBe(201);

      const findRes = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/analytics/collections/orders/find',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          filter: { tier: 'pro', qty: { $gte: 5 } },
          sort: { qty: -1 },
          projection: ['sku', 'qty', '-_id'],
          limit: 1,
          skip: 0,
        },
      });
      expect(findRes.statusCode).toBe(200);
      const findBody = findRes.json<{
        items: Array<{ document: Record<string, unknown> }>;
        nextCursor?: string;
      }>();
      expect(findBody.items.map((x) => x.document)).toEqual([{ sku: 'B-2', qty: 20 }]);
      expect(findBody.nextCursor).toBeDefined();

      const countRes = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/analytics/collections/orders/count',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { filter: { tier: 'pro' } },
      });
      expect(countRes.statusCode).toBe(200);
      expect(countRes.json<{ count: number }>().count).toBe(2);

      // find-one-and-update with returnDocument='before' + stale If-Match check
      const fuaStale = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/analytics/collections/orders/find-one-and-update',
        headers: { authorization: `Bearer ${apiKey}`, 'if-match': '"deadbeef"' },
        payload: { filter: { sku: 'A-1' }, update: { $inc: { qty: 1 } } },
      });
      expect(fuaStale.statusCode).toBe(412);

      const fuaOk = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/analytics/collections/orders/find-one-and-update',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          filter: { sku: 'A-1' },
          update: { $inc: { qty: 3 } },
          returnDocument: 'before',
        },
      });
      expect(fuaOk.statusCode).toBe(200);
      expect(fuaOk.headers['etag']).toBeDefined();
      expect(fuaOk.json<{ document: { document: { qty: number } } }>().document.document.qty).toBe(
        5
      );

      // Upsert creates new doc
      const upsertRes = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/analytics/collections/orders/update-one',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          filter: { sku: 'D-4' },
          update: { $set: { tier: 'enterprise', qty: 50 } },
          upsert: true,
        },
      });
      expect(upsertRes.statusCode).toBe(200);
      expect(upsertRes.json<{ upsertedCount: number }>().upsertedCount).toBe(1);

      const updManyRes = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/analytics/collections/orders/update-many',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { filter: { tier: 'pro' }, update: { $inc: { qty: 1 } } },
      });
      expect(updManyRes.statusCode).toBe(200);
      expect(updManyRes.json<{ modifiedCount: number }>().modifiedCount).toBe(2);

      const delOneRes = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/analytics/collections/orders/find-one-and-delete',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { filter: { sku: 'C-3' } },
      });
      expect(delOneRes.statusCode).toBe(200);
      expect(delOneRes.json<{ deletedCount: number }>().deletedCount).toBe(1);

      const delManyRes = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/analytics/collections/orders/delete-many',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { filter: { tier: 'pro' } },
      });
      expect(delManyRes.statusCode).toBe(200);
      expect(delManyRes.json<{ deletedCount: number }>().deletedCount).toBe(2);

      // OpenAPI includes new endpoints
      const openapiRes = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
      expect(openapiRes.statusCode).toBe(200);
      const spec = openapiRes.json<{ paths: Record<string, unknown> }>();
      expect(spec.paths['/api/v1/collections/{collection}/find']).toBeDefined();
      expect(spec.paths['/api/v1/collections/{collection}/insert-many']).toBeDefined();
      expect(spec.paths['/api/v1/collections/{collection}/update-one']).toBeDefined();
      expect(spec.paths['/api/v1/collections/{collection}/delete-many']).toBeDefined();
    } finally {
      await app.close();
    }
  });
});
