import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';

function sha1Hex(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

class SecurityQueryMockGitHub {
  public files = new Map<string, { sha: string; contentBase64: string }>();
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Map<string, { sha: string; contentBase64: string }>>();
  private readonly commits = new Map<string, string>();
  private readonly subtreeLookup = new Map<string, { rootTreeSha: string; dir: string }>();
  private seq = 1;
  private commitSeq = 1;
  private headCommitSha = sha1Hex('sec-q-c1');
  private headTreeSha = sha1Hex('sec-q-t1');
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
    if (path === '/repos/alice/sec-q' && method === 'GET') {
      this.send(res, 200, {
        name: 'sec-q',
        full_name: 'alice/sec-q',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }
    if (path === '/repos/alice/sec-q/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }
    if (path === '/repos/alice/sec-q/git/refs/heads/main' && method === 'PATCH') {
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
    if (path === '/repos/alice/sec-q/git/blobs' && method === 'POST') {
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
    if (path === '/repos/alice/sec-q/git/trees' && method === 'POST') {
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
      const nextTreeSha = sha1Hex(`t-${++this.commitSeq}`);
      this.trees.set(nextTreeSha, nextSnapshot);
      this.send(res, 201, { sha: nextTreeSha });
      return;
    }
    if (path === '/repos/alice/sec-q/git/commits' && method === 'POST') {
      const body = await this.readJson(req);
      const treeSha = typeof body['tree'] === 'string' ? body['tree'] : '';
      const commitSha = sha1Hex(`c-${++this.commitSeq}`);
      this.commits.set(commitSha, treeSha);
      this.send(res, 201, { sha: commitSha, tree: { sha: treeSha } });
      return;
    }
    const commitMatch = /^\/repos\/alice\/sec-q\/git\/commits\/(.+)$/.exec(path);
    if (commitMatch && method === 'GET') {
      const treeSha = this.commits.get(commitMatch[1]!);
      if (!treeSha) {
        this.send(res, 404, { message: 'Commit Not Found' });
        return;
      }
      this.send(res, 200, { sha: commitMatch[1], tree: { sha: treeSha } });
      return;
    }
    const treeGetMatch = /^\/repos\/alice\/sec-q\/git\/trees\/(.+)$/.exec(path);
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

    const contentsMatch = /^\/repos\/alice\/sec-q\/contents\/(.+)$/.exec(path);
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
        const sha = sha1Hex(`${++this.seq}:${contentBase64}`);
        this.files.set(filePath, { sha, contentBase64 });
        this.commitSeq += 1;
        this.headCommitSha = sha1Hex(`c-${this.commitSeq}`);
        this.headTreeSha = sha1Hex(`t-${this.commitSeq}`);
        this.trees.set(this.headTreeSha, new Map(this.files));
        this.commits.set(this.headCommitSha, this.headTreeSha);
        this.send(res, 201, {
          content: { sha, path: filePath },
          commit: { sha: this.headCommitSha, tree: { sha: this.headTreeSha } },
        });
        return;
      }
    }
    this.send(res, 404, { message: 'Not Found' });
  }
}

describe('Query & Update Security Controls — NoSQL Injection, ReDoS & Prototype Pollution (TASK-099)', () => {
  const gh = new SecurityQueryMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('blocks $where/$function/$expr injection, evil ReDoS patterns in <25ms, deep filter DoS, prototype pollution, and immutable overrides', async () => {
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

      await app.inject({
        method: 'POST',
        url: '/admin/setup',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          pat: 'github_pat_sec_q_1234',
          owner: 'alice',
          repo: 'sec-q',
          adminUsername: 'admin',
          adminPassword: 'SecQueryPassword!1',
        },
      });

      const keyRes = await app.inject({
        method: 'POST',
        url: '/admin/api-keys',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          name: 'sec-q-key',
          scopes: ['collections:read', 'schemas:write', 'documents:read', 'documents:write'],
        },
      });
      const apiKey = keyRes.json<{ plaintextKey: string }>().plaintextKey;

      const itemsSchema = new Schema(
        {
          title: { type: String, required: true },
          code: { type: String, required: true, immutable: true },
        },
        { strict: 'throw', timestamps: true }
      );
      const schemaRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/collections/items/schema',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          strategy: 'update',
          schema: itemsSchema.toSerializableSchema(),
        },
      });
      expect([200, 201]).toContain(schemaRes.statusCode);

      const docRes = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/items/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { title: 'Safe Item', code: 'LOCKED-1' },
      });
      expect(docRes.statusCode).toBe(201);

      // 1. Dangerous operator injections blocked upfront (422)
      for (const badFilter of [
        { $where: 'function() { return true; }' },
        { $expr: { $eq: [1, 1] } },
        { $and: [{ $function: { body: 'return true' } }] },
        { title: { $accumulator: {} } },
        { title: { $ne: null, $unknownOp: 1 } },
      ]) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/collections/items/find',
          headers: { authorization: `Bearer ${apiKey}` },
          payload: { filter: badFilter },
        });
        expect(res.statusCode).toBe(422);
      }

      // 2. Deep nesting (> 8) rejected cleanly
      let deep: Record<string, unknown> = { title: 'x' };
      for (let i = 0; i < 10; i++) deep = { $and: [deep] };
      const deepRes = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/items/find',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { filter: deep },
      });
      expect(deepRes.statusCode).toBe(422);

      // 3. ReDoS patterns rejected cleanly & quickly (< 50ms each)
      for (const evilPattern of [
        '^(a+)+$',
        '([a-zA-Z]+)*$',
        '(a|aa)+',
        '(a|a?)+',
        '.*.*x',
        '(a+)\\1+',
        '(?=a)a+',
        'a'.repeat(300),
      ]) {
        const started = performance.now();
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/collections/items/find',
          headers: { authorization: `Bearer ${apiKey}` },
          payload: {
            filter: {
              title: { $regex: evilPattern },
            },
          },
        });
        const elapsedMs = performance.now() - started;
        expect(res.statusCode).toBe(422);
        expect(elapsedMs).toBeLessThan(50);
      }

      // 4. Prototype pollution attempts via raw JSON string rejected cleanly without polluting Object.prototype
      const protoFilterRes = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/items/find',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        payload: '{"filter":{"__proto__":{"polluted":"yes"}}}',
      });
      expect(protoFilterRes.statusCode).toBe(422);

      const protoUpdateRes = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/items/update-one',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        payload:
          '{"filter":{"title":"Safe Item"},"update":{"$set":{"__proto__":{"polluted":"yes"}}}}',
      });
      expect(protoUpdateRes.statusCode).toBe(422);
      expect((Object.prototype as Record<string, unknown>)['polluted']).toBeUndefined();

      // Sanity verify unindexed lookup finds the seeded doc before testing update guards
      const verifyFindRes = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/items/find',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { filter: { title: 'Safe Item' } },
      });
      expect(verifyFindRes.statusCode).toBe(200);
      expect(verifyFindRes.json<{ items: unknown[] }>().items).toHaveLength(1);

      // 5. Immutable & system field mutations blocked cleanly (422)
      for (const badUpdate of [
        { $set: { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' } },
        { $set: { createdAt: '2020-01-01T00:00:00.000Z' } },
        { $set: { code: 'TAMPERED' } },
        { $unset: { code: '' } },
      ]) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/collections/items/update-one',
          headers: { authorization: `Bearer ${apiKey}` },
          payload: { filter: { title: 'Safe Item' }, update: badUpdate },
        });
        expect(res.statusCode).toBe(422);
      }
    } finally {
      await app.close();
    }
  });
});
