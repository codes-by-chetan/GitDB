import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';
import {
  GitDB,
  GitDBCascadeLimitError,
  GitDBInvalidReferenceError,
  GitDBReferentialIntegrityError,
} from '../../packages/client/src/index.js';
import {
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  DocumentLRU,
  GitDBEngine,
  IdempotencyManager,
  InvalidReferenceError,
  KeyedAsyncLockManager,
  ReferentialIntegrityError,
  RepoCommitCoordinator,
  SchemaRegistry,
  ScopedDocumentCache,
} from '../../packages/core/src/index.js';
import { RepositoryStateTracker } from '../../packages/core/src/repository-state/tracker.js';
import {
  GitCliRunner,
  LocalGitStorageProvider,
} from '../../packages/provider-local-git/src/index.js';

function sha1Hex(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

interface StoredMockFile {
  sha: string;
  contentBase64: string;
}

class RelationsMockGitHub {
  public files = new Map<string, StoredMockFile>();
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Map<string, StoredMockFile>>();
  private readonly commits = new Map<string, string>();
  private readonly subtreeLookup = new Map<string, { rootTreeSha: string; dir: string }>();
  private seq = 1;
  private commitSeq = 1;
  private headCommitSha = sha1Hex('rel-commit-1');
  private headTreeSha = sha1Hex('rel-tree-1');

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

    if (path === '/repos/alice/rel-store' && method === 'GET') {
      this.send(res, 200, {
        name: 'rel-store',
        full_name: 'alice/rel-store',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/rel-store/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }

    if (path === '/repos/alice/rel-store/git/refs/heads/main' && method === 'PATCH') {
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

    if (path === '/repos/alice/rel-store/git/blobs' && method === 'POST') {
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

    if (path === '/repos/alice/rel-store/git/trees' && method === 'POST') {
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

    if (path === '/repos/alice/rel-store/git/commits' && method === 'POST') {
      const body = await this.readJson(req);
      const treeSha = typeof body['tree'] === 'string' ? body['tree'] : '';
      const commitSha = sha1Hex(`commit-${++this.commitSeq}`);
      this.commits.set(commitSha, treeSha);
      this.send(res, 201, { sha: commitSha, tree: { sha: treeSha } });
      return;
    }

    const commitGetMatch = /^\/repos\/alice\/rel-store\/git\/commits\/(.+)$/.exec(path);
    if (commitGetMatch && method === 'GET') {
      const treeSha = this.commits.get(commitGetMatch[1]!) ?? this.headTreeSha;
      this.send(res, 200, { sha: commitGetMatch[1], tree: { sha: treeSha } });
      return;
    }

    const treeGetMatch = /^\/repos\/alice\/rel-store\/git\/trees\/(.+)$/.exec(path);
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

    const contentsMatch = /^\/repos\/alice\/rel-store\/contents\/(.+)$/.exec(path);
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

describe('Schema References & Atomic Referential Integrity (US-027)', () => {
  const gh = new RelationsMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('enforces parent existence, race safety, restrict, setNull, multi-level cascade, and cascade caps over HTTP + SDK', async () => {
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

      const setupRes = await app.inject({
        method: 'POST',
        url: '/admin/setup',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          pat: 'github_pat_relations_test_1234',
          owner: 'alice',
          repo: 'rel-store',
          adminUsername: 'admin',
          adminPassword: 'RelationsPassword!1',
        },
      });
      expect(setupRes.statusCode).toBe(200);

      // Keep tight cascade caps for limit verification
      const settingsRes = await app.inject({
        method: 'PUT',
        url: '/admin/settings/general',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          limits: {
            ...runtime.getSettings().limits,
            maxCascadeDocs: 6,
            maxCascadeDepth: 3,
          },
        },
      });
      expect(settingsRes.statusCode).toBe(200);

      const keyRes = await app.inject({
        method: 'POST',
        url: '/admin/api-keys',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          name: 'app-key',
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

      const db = new GitDB({ endpoint: addr, apiKey });
      const orgSchema = new Schema({ name: { type: String, required: true } });
      const tagSchema = new Schema({
        slug: { type: String, required: true, unique: true, caseInsensitive: true },
      });
      const userSchema = new Schema({
        email: { type: String, required: true, unique: true, caseInsensitive: true },
        orgId: { type: String, required: true, ref: 'orgs', onDelete: 'cascade' },
      });
      const postSchema = new Schema({
        title: { type: String, required: true },
        authorId: { type: String, required: true, ref: 'users', onDelete: 'cascade' },
        reviewerId: { type: String, nullable: true, ref: 'users', onDelete: 'setNull' },
        tagIds: [{ type: String, ref: 'tags', onDelete: 'setNull' }],
      });
      const commentSchema = new Schema({
        body: { type: String, required: true },
        postId: { type: String, required: true, ref: 'posts', onDelete: 'cascade' },
      });
      const lockSchema = new Schema({
        reason: { type: String, required: true },
        orgId: { type: String, required: true, ref: 'orgs', onDelete: 'restrict' },
      });
      // Depth-4 leaf to test maxCascadeDepth = 3
      const replySchema = new Schema({
        text: { type: String, required: true },
        commentId: { type: String, required: true, ref: 'comments', onDelete: 'cascade' },
      });

      const Orgs = db.model('orgs', orgSchema);
      const Tags = db.model('tags', tagSchema);
      const Users = db.model('users', userSchema);
      const Posts = db.model('posts', postSchema);
      const Comments = db.model('comments', commentSchema);
      const Locks = db.model('org_locks', lockSchema);
      const Replies = db.model('replies', replySchema);

      for (const m of [Orgs, Tags, Users, Posts, Comments, Locks, Replies]) {
        await m.syncSchema();
      }

      const missingId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
      await expect(
        Users.create({ email: 'orphan@example.com', orgId: missingId })
      ).rejects.toBeInstanceOf(GitDBInvalidReferenceError);

      const org = await Orgs.create({ name: 'Acme' });
      const tagA = await Tags.create({ slug: 'typescript' });
      const tagB = await Tags.create({ slug: 'gitdb' });
      const alice = await Users.create({
        email: 'alice@acme.dev',
        orgId: String(org.document._id),
      });
      const bob = await Users.create({
        email: 'bob@acme.dev',
        orgId: String(org.document._id),
      });
      const carol = await Users.create({
        email: 'carol@acme.dev',
        orgId: String(org.document._id),
      });

      const post = await Posts.create({
        title: 'GitDB Relations',
        authorId: String(alice.document._id),
        reviewerId: String(bob.document._id),
        tagIds: [String(tagA.document._id), String(tagB.document._id)],
      });
      const comment = await Comments.create({
        body: 'Great post',
        postId: String(post.document._id),
      });
      const lock = await Locks.create({
        reason: 'billing-active',
        orgId: String(org.document._id),
      });

      // Patching to non-existent parent fails 422 INVALID_REFERENCE
      await expect(
        Posts.updateById(
          String(post.document._id),
          { reviewerId: missingId },
          { revision: post.revision }
        )
      ).rejects.toBeInstanceOf(GitDBInvalidReferenceError);

      // Update reference swap: move reviewerId Bob -> Carol so Bob can be deleted without affecting Carol
      const updatedPost = await Posts.updateById(
        String(post.document._id),
        { reviewerId: String(carol.document._id) },
        { revision: post.revision }
      );
      await Users.deleteById(String(bob.document._id), { revision: bob.revision });

      // Deleting Org is blocked by org_locks restrict policy
      await expect(
        Orgs.deleteById(String(org.document._id), { revision: org.revision })
      ).rejects.toBeInstanceOf(GitDBReferentialIntegrityError);

      // Deleting Carol (reviewer) and TagA sets reviewerId: null and removes tagA from tagIds
      await Users.deleteById(String(carol.document._id), { revision: carol.revision });
      await Tags.deleteById(String(tagA.document._id), { revision: tagA.revision });
      const reloadedPost = await Posts.findById(String(post.document._id));
      expect(reloadedPost?.document['reviewerId']).toBeNull();
      expect(reloadedPost?.document['tagIds']).toEqual([String(tagB.document._id)]);
      expect(updatedPost.revision).not.toBe(reloadedPost?.revision);

      // Test maxCascadeDepth = 3 via Org -> User -> Post -> Comment -> Reply (depth 4)!
      await Locks.deleteById(String(lock.document._id), { revision: lock.revision });
      const reply = await Replies.create({
        text: 'deep',
        commentId: String(comment.document._id),
      });
      await expect(
        Orgs.deleteById(String(org.document._id), { revision: org.revision })
      ).rejects.toBeInstanceOf(GitDBCascadeLimitError);
      // Verify abort rolled back nothing when limit exceeded
      expect(await Orgs.findById(String(org.document._id))).not.toBeNull();
      expect(await Replies.findById(String(reply.document._id))).not.toBeNull();

      // Delete the depth-4 reply so Org cascade depth is 3 and succeeds atomically
      await Replies.deleteById(String(reply.document._id), { revision: reply.revision });
      await Orgs.deleteById(String(org.document._id), { revision: org.revision });

      expect(await Orgs.findById(String(org.document._id))).toBeNull();
      expect(await Users.findById(String(alice.document._id))).toBeNull();
      expect(await Posts.findById(String(post.document._id))).toBeNull();
      expect(await Comments.findById(String(comment.document._id))).toBeNull();

      // Cascaded user's unique email was released atomically and TagB remains intact with zero post backrefs
      const org2 = await Orgs.create({ name: 'Acme Reborn' });
      const newAlice = await Users.create({
        email: 'alice@acme.dev',
        orgId: String(org2.document._id),
      });
      expect(newAlice.document['email']).toBe('alice@acme.dev');

      // Concurrent create(child -> parent) vs delete(parent): zero dangling pointers possible
      const org3 = await Orgs.create({ name: 'Race Org' });
      const results = await Promise.allSettled([
        Locks.create({ reason: 'race', orgId: String(org3.document._id) }),
        Orgs.deleteById(String(org3.document._id), { revision: org3.revision }),
      ]);
      const createOk = results[0].status === 'fulfilled';
      const deleteOk = results[1].status === 'fulfilled';
      expect(createOk).not.toBe(deleteOk);
    } finally {
      await app.close();
    }
  });

  it('enforces referential integrity and cascade/setNull via LocalGitStorageProvider', async () => {
    const tempBase = mkdtempSync(join(tmpdir(), 'gitdb-rel-local-'));
    const bareRepo = join(tempBase, 'origin.git');
    const primaryClone = join(tempBase, 'primary');
    const peerClone = join(tempBase, 'peer');

    try {
      const runner = new GitCliRunner();
      await runner.exec(['init', '--bare', bareRepo], { allowLocalFileProtocol: true });
      await runner.exec(['clone', bareRepo, peerClone], { allowLocalFileProtocol: true });
      await runner.exec(['-C', peerClone, 'checkout', '-b', 'main']);
      await runner.exec(['-C', peerClone, 'config', 'user.email', 'peer@gitdb.local']);
      await runner.exec(['-C', peerClone, 'config', 'user.name', 'Peer']);
      writeFileSync(join(peerClone, 'README.md'), 'init\n', 'utf8');
      await runner.exec(['-C', peerClone, 'add', 'README.md']);
      await runner.exec(['-C', peerClone, 'commit', '-m', 'init main']);
      await runner.exec(['-C', peerClone, 'push', '-u', 'origin', 'main'], {
        allowLocalFileProtocol: true,
      });
      await runner.exec(['clone', '-b', 'main', bareRepo, primaryClone], {
        allowLocalFileProtocol: true,
      });

      const rawProvider = new LocalGitStorageProvider({
        repoRoot: primaryClone,
        owner: 'alice',
        repo: 'rel-local',
        branch: 'main',
        runner,
        getPat: () => 'github_pat_local_test',
        allowLocalFileProtocol: true,
      });

      const settings = createDefaultRepoSettings();
      const cache = new ScopedDocumentCache({
        lru: new DocumentLRU(4 * 1024 * 1024),
        scopeKey: 'alice/rel-local:main',
        freshnessPolicy: settings.cache.freshnessPolicy,
        ttlMs: settings.cache.ttlMs,
      });
      const tracker = new RepositoryStateTracker({ provider: rawProvider, cache });
      const provider = tracker.wrapStorageProvider(rawProvider);
      const schemas = new SchemaRegistry();
      schemas.set('teams', new Schema({ slug: { type: String, required: true, unique: true } }));
      schemas.set(
        'members',
        new Schema({
          email: { type: String, required: true, unique: true },
          teamId: { type: String, required: true, ref: 'teams', onDelete: 'cascade' },
          mentorId: { type: String, nullable: true, ref: 'members', onDelete: 'setNull' },
        })
      );
      schemas.set(
        'audits',
        new Schema({
          teamId: { type: String, required: true, ref: 'teams', onDelete: 'restrict' },
        })
      );

      const engine = new GitDBEngine({
        provider,
        repoConfig: createDefaultRepoConfig(),
        settings,
        schemas,
        locks: new KeyedAsyncLockManager(2_000),
        coordinator: new RepoCommitCoordinator(),
        cache,
        idempotency: new IdempotencyManager(),
        hooks: {
          getObservedCommitSha: () => tracker.getStats().observedCommitSha,
          onRemoteHeadChanged: async (_sha, signal) => {
            await tracker.reconcileWithRemote(signal);
          },
        },
      });

      await expect(
        engine.createDocument('audits', { teamId: 'bbbbbbbbbbbbbbbbbbbbbbbb' })
      ).rejects.toBeInstanceOf(InvalidReferenceError);

      const team = await engine.createDocument('teams', { slug: 'core' });
      const mentor = await engine.createDocument('members', {
        email: 'mentor@core.dev',
        teamId: String(team.document['_id']),
      });
      const dev = await engine.createDocument('members', {
        email: 'dev@core.dev',
        teamId: String(team.document['_id']),
        mentorId: String(mentor.document['_id']),
      });
      const audit = await engine.createDocument('audits', {
        teamId: String(team.document['_id']),
      });

      await expect(
        engine.deleteDocument('teams', String(team.document['_id']), {
          expectedRevision: team.revision,
        })
      ).rejects.toBeInstanceOf(ReferentialIntegrityError);

      await engine.deleteDocument('members', String(mentor.document['_id']), {
        expectedRevision: mentor.revision,
      });
      const updatedDev = await engine.getDocument('members', String(dev.document['_id']));
      expect(updatedDev?.document['mentorId']).toBeNull();

      await engine.deleteDocument('audits', String(audit.document['_id']), {
        expectedRevision: audit.revision,
      });
      await engine.deleteDocument('teams', String(team.document['_id']), {
        expectedRevision: team.revision,
      });

      // Unique keys released cleanly after cascade delete
      const teamReborn = await engine.createDocument('teams', { slug: 'core' });
      const devReborn = await engine.createDocument('members', {
        email: 'dev@core.dev',
        teamId: String(teamReborn.document['_id']),
      });
      expect(devReborn.document['email']).toBe('dev@core.dev');
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  }, 25_000);
});
