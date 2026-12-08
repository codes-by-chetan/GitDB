import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { GitDB, Schema } from '@gitdb/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';

function sha1Hex(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

interface MockStoredFile {
  sha: string;
  contentBase64: string;
}

class SdkParityMockGitHub {
  public files = new Map<string, MockStoredFile>();
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Map<string, MockStoredFile>>();
  private readonly commits = new Map<string, string>();
  private readonly subtreeLookup = new Map<string, { rootTreeSha: string; dir: string }>();
  private seq = 1;
  private commitSeq = 1;
  private headCommitSha = sha1Hex('sdk-parity-c1');
  private headTreeSha = sha1Hex('sdk-parity-t1');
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
    if (path === '/repos/alice/sdk-parity' && method === 'GET') {
      this.send(res, 200, {
        name: 'sdk-parity',
        full_name: 'alice/sdk-parity',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }
    if (path === '/repos/alice/sdk-parity/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }
    if (path === '/repos/alice/sdk-parity/git/refs/heads/main' && method === 'PATCH') {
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
    if (path === '/repos/alice/sdk-parity/git/blobs' && method === 'POST') {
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
    if (path === '/repos/alice/sdk-parity/git/trees' && method === 'POST') {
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
    if (path === '/repos/alice/sdk-parity/git/commits' && method === 'POST') {
      const body = await this.readJson(req);
      const treeSha = typeof body['tree'] === 'string' ? body['tree'] : '';
      const commitSha = sha1Hex(`commit-${++this.commitSeq}`);
      this.commits.set(commitSha, treeSha);
      this.send(res, 201, { sha: commitSha, tree: { sha: treeSha } });
      return;
    }
    const commitMatch = /^\/repos\/alice\/sdk-parity\/git\/commits\/(.+)$/.exec(path);
    if (commitMatch && method === 'GET') {
      const treeSha = this.commits.get(commitMatch[1]!) ?? this.headTreeSha;
      this.send(res, 200, { sha: commitMatch[1], tree: { sha: treeSha } });
      return;
    }
    const treeGetMatch = /^\/repos\/alice\/sdk-parity\/git\/trees\/(.+)$/.exec(path);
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

    const contentsMatch = /^\/repos\/alice\/sdk-parity\/contents\/(.+)$/.exec(path);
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
      if (method === 'DELETE') {
        const existing = this.files.get(filePath);
        if (!existing) {
          this.send(res, 404, { message: 'Not Found' });
          return;
        }
        this.files.delete(filePath);
        this.commitSeq += 1;
        this.headCommitSha = sha1Hex(`c-${this.commitSeq}`);
        this.headTreeSha = sha1Hex(`t-${this.commitSeq}`);
        this.trees.set(this.headTreeSha, new Map(this.files));
        this.commits.set(this.headCommitSha, this.headTreeSha);
        this.send(res, 200, {
          commit: { sha: this.headCommitSha, tree: { sha: this.headTreeSha } },
        });
        return;
      }
    }

    this.send(res, 404, { message: 'Not Found' });
  }
}

describe('@gitdb/client Live HTTP Mongoose Parity (US-030 / TASK-102)', () => {
  const gh = new SdkParityMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('executes full Model + QueryBuilder + DocumentInstance + Hooks suite end-to-end against live Fastify server', async () => {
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
      const address = await app.listen({ host: '127.0.0.1', port: 0 });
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
          pat: 'github_pat_sdk_parity_1234',
          owner: 'alice',
          repo: 'sdk-parity',
          adminUsername: 'admin',
          adminPassword: 'SdkParityPassword!1',
        },
      });

      const keyRes = await app.inject({
        method: 'POST',
        url: '/admin/api-keys',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          name: 'sdk-parity-key',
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

      const authorSchema = new Schema(
        {
          name: { type: String, required: true, trim: true },
          email: { type: String, required: true, unique: true, caseInsensitive: true },
          secretNote: { type: String, default: 'private' },
        },
        { strict: 'throw', timestamps: true }
      );
      const savedHookEvents: string[] = [];
      authorSchema.pre('save', (ctx) => {
        savedHookEvents.push(`author:pre:save:${ctx.isNew ? 'new' : 'upd'}`);
        if (ctx.document && typeof ctx.document['email'] === 'string') {
          ctx.document['email'] = ctx.document['email'].trim().toLowerCase();
        }
      });

      const articleSchema = new Schema(
        {
          title: { type: String, required: true, trim: true },
          category: { type: String, default: 'tech', index: true },
          views: { type: Number, default: 0 },
          tags: [String],
          authorId: {
            type: String,
            required: true,
            ref: 'authors',
            index: true,
            onDelete: 'restrict',
          },
        },
        { strict: 'throw', timestamps: true }
      );

      const client = new GitDB({ endpoint: address, apiKey });
      const blogDb = client.db('blog');
      const Author = blogDb.model('authors', authorSchema);
      const Article = blogDb.model('articles', articleSchema);
      await blogDb.syncSchemas({ strategy: 'update' });

      // 1. new Author(...) + .save() + update via Proxy property + .save()
      const ada = new Author({ name: 'Ada Lovelace', email: '  ADA@EXAMPLE.COM  ' });
      await ada.save();
      expect(ada.email).toBe('ada@example.com');
      expect(savedHookEvents).toEqual(['author:pre:save:new']);

      ada.name = 'Augusta Ada King';
      await ada.save();
      expect(ada.name).toBe('Augusta Ada King');
      expect(savedHookEvents).toEqual(['author:pre:save:new', 'author:pre:save:upd']);

      const authorId = ada._id!;

      // 2. insertMany atomic batch
      const batch = await Article.insertMany([
        { title: 'Alpha Engine', category: 'tech', views: 50, tags: ['core'], authorId },
        { title: 'Beta Notes', category: 'tech', views: 10, tags: ['guide'], authorId },
        { title: 'Gamma Draft', category: 'other', views: 30, tags: ['misc'], authorId },
      ]);
      expect(batch.insertedCount).toBe(3);

      // 3. find() + sort + skip + limit + select + populate
      const found = await Article.find({ category: 'tech' })
        .sort('-views')
        .limit(1)
        .select('title views authorId')
        .populate('authorId', ['name', 'email']);
      expect(found).toHaveLength(1);
      expect(found[0]!.document.title).toBe('Alpha Engine');
      expect(found[0]!.document.authorId).toEqual({
        _id: authorId,
        name: 'Augusta Ada King',
        email: 'ada@example.com',
      });
      expect(Reflect.get(found[0]!.document, 'category')).toBeUndefined();

      // 4. findPage, findOne, findById().select(), exists, countDocuments
      const page1 = await Article.findPage({ category: 'tech' }).sort('-views').limit(1);
      expect(page1.items).toHaveLength(1);
      expect(page1.nextCursor).toBeTruthy();

      const single = await Article.findOne({ authorId }).sort('views');
      expect(single?.document.title).toBe('Beta Notes');

      const betaId = single!.document._id;
      const byIdProjected = await Article.findById(betaId).select(['title']);
      expect(byIdProjected?.document.title).toBe('Beta Notes');
      expect(
        byIdProjected ? Reflect.get(byIdProjected.document, 'views') : 'missing'
      ).toBeUndefined();

      expect(await Article.exists({ title: 'Gamma Draft' })).toEqual({
        _id: batch.items[2]!.document._id,
      });
      expect(await Article.exists({ title: 'Nonexistent' })).toBeNull();
      expect(await Article.countDocuments({ category: 'tech' })).toBe(2);

      // 5. updateOne ($inc / $push / upsert) + updateMany
      const incRes = await Article.updateOne(
        { _id: betaId },
        { $inc: { views: 25 }, $push: { tags: 'featured' } }
      );
      expect(incRes.modifiedCount).toBe(1);
      expect(incRes.document?.document.views).toBe(35);
      expect(incRes.document?.document.tags).toEqual(['guide', 'featured']);

      const upsertRes = await Article.updateOne(
        { title: 'Upserted Story', authorId },
        { $set: { category: 'other', views: 5 }, $setOnInsert: { tags: ['auto'] } },
        { upsert: true }
      );
      expect(upsertRes.upsertedCount).toBe(1);
      expect(upsertRes.upsertedId).toBeTruthy();

      const updMany = await Article.updateMany({ category: 'tech' }, { $inc: { views: 1 } });
      expect(updMany.modifiedCount).toBe(2);

      // 6. findOneAndUpdate (`new: false` -> before, `new: true` -> after) & findByIdAndUpdate
      const beforeDoc = await Article.findOneAndUpdate(
        { _id: betaId },
        { $set: { title: 'Beta Revised' } },
        { new: false }
      );
      expect(beforeDoc?.document.title).toBe('Beta Notes');

      const afterDoc = await Article.findByIdAndUpdate(
        betaId,
        { $inc: { views: 4 } },
        { new: true }
      );
      expect(afterDoc?.document.title).toBe('Beta Revised');
      expect(afterDoc?.document.views).toBe(40);

      // 7. replaceOne + hydrate + deleteOne / findOneAndDelete / findByIdAndDelete / deleteMany
      const replaced = await Article.replaceOne(
        { _id: betaId },
        { title: 'Beta Replaced', category: 'tech', views: 99, tags: ['clean'], authorId }
      );
      expect(replaced.modifiedCount).toBe(1);
      expect(replaced.document?.document.views).toBe(99);

      const delById = await Article.findByIdAndDelete(upsertRes.upsertedId!);
      expect(delById?.document.title).toBe('Upserted Story');

      const delOne = await Article.deleteOne({ title: 'Gamma Draft' });
      expect(delOne.deletedCount).toBe(1);

      const hydratedAlpha = Article.hydrate(batch.items[0]!);
      const refreshedAlpha = await Article.findById(hydratedAlpha._id!);
      const freshHydrated = Article.hydrate(refreshedAlpha!);
      const instDel = await freshHydrated.deleteOne();
      expect(instDel.deleted).toBe(true);

      const delRest = await Article.deleteMany({ authorId });
      expect(delRest.deletedCount).toBe(1);
      expect(await Article.countDocuments({})).toBe(0);

      // Parent author cleanup via instance deleteOne now succeeds (0 children remaining)
      const adaReloaded = await Author.findById(authorId);
      await Author.hydrate(adaReloaded!).deleteOne();
      expect(await Author.countDocuments({})).toBe(0);
    } finally {
      await app.close();
    }
  });
});
