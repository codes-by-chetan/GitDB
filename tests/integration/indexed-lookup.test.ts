import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';
import { GitDB, GitDBValidationError } from '../../packages/client/src/index.js';

function sha1Hex(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

interface StoredMockFile {
  sha: string;
  contentBase64: string;
}

class LookupMockGitHub {
  public files = new Map<string, StoredMockFile>();
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Map<string, StoredMockFile>>();
  private readonly commits = new Map<string, string>();
  private readonly subtreeLookup = new Map<string, { rootTreeSha: string; dir: string }>();
  private seq = 1;
  private commitSeq = 1;
  private headCommitSha = sha1Hex('lookup-commit-1');
  private headTreeSha = sha1Hex('lookup-tree-1');
  public contentsGetCalls = 0;
  public treeListCalls = 0;

  private server = createServer((req, res) => {
    void this.handle(req, res);
  });
  public baseUrl = '';

  constructor() {
    this.trees.set(this.headTreeSha, new Map());
    this.commits.set(this.headCommitSha, this.headTreeSha);
  }

  public resetReadCounters(): void {
    this.contentsGetCalls = 0;
    this.treeListCalls = 0;
  }

  public overwriteRawFile(path: string, jsonText: string): void {
    const contentBase64 = Buffer.from(jsonText, 'utf8').toString('base64');
    const sha = sha1Hex(`ext-${++this.seq}-${contentBase64}`);
    this.blobs.set(sha, contentBase64);
    this.files.set(path, { sha, contentBase64 });
    this.commitSeq += 1;
    this.headCommitSha = sha1Hex(`commit-${this.commitSeq}`);
    this.headTreeSha = sha1Hex(`tree-${this.commitSeq}`);
    this.trees.set(this.headTreeSha, new Map(this.files));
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

    if (path === '/repos/alice/lookup-store' && method === 'GET') {
      this.send(res, 200, {
        name: 'lookup-store',
        full_name: 'alice/lookup-store',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/lookup-store/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }

    if (path === '/repos/alice/lookup-store/git/refs/heads/main' && method === 'PATCH') {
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

    if (path === '/repos/alice/lookup-store/git/blobs' && method === 'POST') {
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

    if (path === '/repos/alice/lookup-store/git/trees' && method === 'POST') {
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

    if (path === '/repos/alice/lookup-store/git/commits' && method === 'POST') {
      const body = await this.readJson(req);
      const treeSha = typeof body['tree'] === 'string' ? body['tree'] : '';
      const commitSha = sha1Hex(`commit-${++this.commitSeq}`);
      this.commits.set(commitSha, treeSha);
      this.send(res, 201, { sha: commitSha, tree: { sha: treeSha } });
      return;
    }

    const commitGetMatch = /^\/repos\/alice\/lookup-store\/git\/commits\/(.+)$/.exec(path);
    if (commitGetMatch && method === 'GET') {
      const treeSha = this.commits.get(commitGetMatch[1]!) ?? this.headTreeSha;
      this.send(res, 200, { sha: commitGetMatch[1], tree: { sha: treeSha } });
      return;
    }

    const treeGetMatch = /^\/repos\/alice\/lookup-store\/git\/trees\/(.+)$/.exec(path);
    if (treeGetMatch && method === 'GET') {
      this.treeListCalls += 1;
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
      snapshot ??= this.files;
      const rootSha = this.subtreeLookup.get(treeSha)?.rootTreeSha ?? treeSha;
      const prefix = dir ? `${dir}/` : '';
      const tree: Array<{ path: string; type: 'blob' | 'tree'; sha: string }> = [];
      const seenSubtrees = new Set<string>();
      for (const [f, rec] of snapshot.entries()) {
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
          if (!seenSubtrees.has(fullSub)) {
            seenSubtrees.add(fullSub);
            const subSha = sha1Hex(`subtree:${rootSha}:${fullSub}`);
            this.subtreeLookup.set(subSha, { rootTreeSha: rootSha, dir: fullSub });
            tree.push({ path: sub, type: 'tree', sha: subSha });
          }
        }
      }
      this.send(res, 200, { sha: treeSha, truncated: false, tree });
      return;
    }

    const contentsMatch = /^\/repos\/alice\/lookup-store\/contents\/(.+)$/.exec(path);
    if (contentsMatch) {
      const filePath = contentsMatch[1]!.split('/').map(decodeURIComponent).join('/');
      if (method === 'GET') {
        this.contentsGetCalls += 1;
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
        this.send(res, 404, { message: 'Not Found' });
        return;
      }

      if (method === 'PUT') {
        const body = await this.readJson(req);
        this.seq += 1;
        this.commitSeq += 1;
        const newSha = sha1Hex(`blob-${this.seq}-${filePath}`);
        const cSha = sha1Hex(`commit-${this.commitSeq}`);
        const tSha = sha1Hex(`tree-${this.commitSeq}`);
        const contentBase64 = typeof body['content'] === 'string' ? body['content'] : '';
        this.blobs.set(newSha, contentBase64);
        this.files.set(filePath, { sha: newSha, contentBase64 });
        this.trees.set(tSha, new Map(this.files));
        this.commits.set(cSha, tSha);
        this.headCommitSha = cSha;
        this.headTreeSha = tSha;
        this.send(res, 201, {
          content: { sha: newSha },
          commit: { sha: cSha, tree: { sha: tSha } },
        });
        return;
      }
    }

    this.send(res, 404, { message: 'Not Found' });
  }
}

describe('O(1) Indexed Lookup Endpoints & SDK Integration (TASK-087)', () => {
  const gh = new LookupMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('serves findByUnique (<=2 GETs cold, 0 GETs cached, 404 absent, ETag), paginated lookupByIndex, and self-heals stale markers', async () => {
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
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });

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
          pat: 'github_pat_lookup_test_1234',
          owner: 'alice',
          repo: 'lookup-store',
          adminUsername: 'admin',
          adminPassword: 'LookupPassword!1',
        },
      });

      const keyRes = await app.inject({
        method: 'POST',
        url: '/admin/api-keys',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          name: 'lookup-key',
          scopes: ['collections:read', 'schemas:write', 'documents:read', 'documents:write'],
        },
      });
      const apiKey = keyRes.json<{ plaintextKey: string }>().plaintextKey;

      const client = new GitDB({ endpoint: addr, apiKey });
      const userSchema = new Schema({
        email: { type: String, required: true, unique: true, caseInsensitive: true },
        role: { type: String, required: true, index: true },
        name: { type: String, required: true },
      });
      const User = client.model('users', userSchema);
      await User.syncSchema();

      const alice = await User.create({
        email: 'alice@example.com',
        role: 'admin',
        name: 'Alice',
      });
      await User.create({ email: 'bob@example.com', role: 'admin', name: 'Bob' });
      await User.create({ email: 'carol@example.com', role: 'member', name: 'Carol' });

      // 1. Warm lookup (marker + doc cached at create) -> 0 upstream HTTP calls!
      gh.resetReadCounters();
      const warmHit = await User.findByUnique({ email: 'ALICE@Example.com' });
      expect(warmHit).not.toBeNull();
      expect(warmHit!.document._id).toBe(alice.document._id);
      expect(gh.contentsGetCalls).toBe(0);
      expect(gh.treeListCalls).toBe(0);

      // 2. Cold lookup after cache flush -> <= 2 GETs (marker + doc) and 0 tree scans!
      runtime.cache.invalidateScope();
      gh.resetReadCounters();
      const coldHit = await User.findByUnique({ email: 'alice@example.com' });
      expect(coldHit).not.toBeNull();
      expect(coldHit!.revision).toBe(alice.revision);
      expect(gh.contentsGetCalls).toBeLessThanOrEqual(2);
      expect(gh.treeListCalls).toBe(0);

      // Subsequent lookup hits cache again (0 GETs)
      gh.resetReadCounters();
      const cachedAgain = await User.findByUnique({ email: 'alice@example.com' });
      expect(cachedAgain!.document._id).toBe(alice.document._id);
      expect(gh.contentsGetCalls).toBe(0);

      // Raw HTTP /lookup returns 200 + ETag header when matched, 404 when absent
      const rawOk = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/users/lookup',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { filter: { email: 'alice@example.com' }, uniqueOnly: true },
      });
      expect(rawOk.statusCode).toBe(200);
      expect(rawOk.headers['etag']).toBe(`"${alice.revision}"`);

      const rawMiss = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/users/lookup',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { filter: { email: 'nobody@example.com' }, uniqueOnly: true },
      });
      expect(rawMiss.statusCode).toBe(404);
      expect(await User.findByUnique({ email: 'nobody@example.com' })).toBeNull();

      // 3. Secondary index lookup pagination (role='admin' returns 2 paginated docs, 0 tree scans)
      gh.resetReadCounters();
      const page1 = await User.lookupByIndex({ role: 'admin' }, { limit: 1 });
      expect(page1.indexType).toBe('secondary');
      expect(page1.totalCount).toBe(2);
      expect(page1.items).toHaveLength(1);
      expect(page1.nextCursor).toBeDefined();

      const page2 = await User.lookupByIndex(
        { role: 'admin' },
        { limit: 1, cursor: page1.nextCursor }
      );
      expect(page2.items).toHaveLength(1);
      expect(page2.items[0]!.document._id).not.toBe(page1.items[0]!.document._id);
      expect(gh.treeListCalls).toBe(0);

      // 4. Reject unindexed filter field cleanly (422) rather than scanning collection
      await expect(User.lookupByIndex({ name: 'Alice' })).rejects.toBeInstanceOf(
        GitDBValidationError
      );

      // 5. Stale marker self-healing: simulate external edit on GitHub changing Alice's email directly
      gh.overwriteRawFile(
        alice.path,
        JSON.stringify(
          {
            ...alice.document,
            email: 'alice-externally-moved@example.com',
          },
          null,
          2
        ) + '\n'
      );
      runtime.cache.invalidateScope();

      const healedMiss = await User.findByUnique({ email: 'alice@example.com' });
      expect(healedMiss).toBeNull();

      // Self-healing deleted the stale marker, so another user can now claim 'alice@example.com'
      const reclaimed = await User.create({
        email: 'alice@example.com',
        role: 'member',
        name: 'New Alice',
      });
      expect(reclaimed.document._id).not.toBe(alice.document._id);
    } finally {
      await app.close();
    }
  });
});
