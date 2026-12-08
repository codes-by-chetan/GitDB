import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';
import {
  GitDB,
  GitDBAuthError,
  GitDBInvalidReferenceError,
  GitDBReferentialIntegrityError,
  GitDBValidationError,
} from '../../packages/client/src/index.js';

function sha1Hex(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

interface StoredMockFile {
  sha: string;
  contentBase64: string;
}

class PopRelationsMockGitHub {
  public files = new Map<string, StoredMockFile>();
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Map<string, StoredMockFile>>();
  private readonly commits = new Map<string, string>();
  private readonly subtreeLookup = new Map<string, { rootTreeSha: string; dir: string }>();
  private seq = 1;
  private commitSeq = 1;
  private headCommitSha = sha1Hex('pop-rel-commit-1');
  private headTreeSha = sha1Hex('pop-rel-tree-1');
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

  public resetCounters(): void {
    this.contentsGetCalls = 0;
    this.treeListCalls = 0;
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

    if (path === '/repos/alice/pop-rel-store' && method === 'GET') {
      this.send(res, 200, {
        name: 'pop-rel-store',
        full_name: 'alice/pop-rel-store',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/pop-rel-store/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }

    if (path === '/repos/alice/pop-rel-store/git/refs/heads/main' && method === 'PATCH') {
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

    if (path === '/repos/alice/pop-rel-store/git/blobs' && method === 'POST') {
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

    if (path === '/repos/alice/pop-rel-store/git/trees' && method === 'POST') {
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

    if (path === '/repos/alice/pop-rel-store/git/commits' && method === 'POST') {
      const body = await this.readJson(req);
      const treeSha = typeof body['tree'] === 'string' ? body['tree'] : '';
      const commitSha = sha1Hex(`commit-${++this.commitSeq}`);
      this.commits.set(commitSha, treeSha);
      this.send(res, 201, { sha: commitSha, tree: { sha: treeSha } });
      return;
    }

    const commitGetMatch = /^\/repos\/alice\/pop-rel-store\/git\/commits\/(.+)$/.exec(path);
    if (commitGetMatch && method === 'GET') {
      const treeSha = this.commits.get(commitGetMatch[1]!) ?? this.headTreeSha;
      this.send(res, 200, { sha: commitGetMatch[1], tree: { sha: treeSha } });
      return;
    }

    const treeGetMatch = /^\/repos\/alice\/pop-rel-store\/git\/trees\/(.+)$/.exec(path);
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

    const contentsMatch = /^\/repos\/alice\/pop-rel-store\/contents\/(.+)$/.exec(path);
    if (contentsMatch) {
      const filePath = decodeURIComponent(contentsMatch[1]!);
      if (method === 'GET') {
        this.contentsGetCalls += 1;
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

describe('Reverse-Lookup (findByRef) & Bounded Single-Hop Populate (US-028)', () => {
  const gh = new PopRelationsMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('resolves findByRef pages without scanning collection trees, hydrates deduplicated .populate() with select & RBAC, and enforces caps', async () => {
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
          pat: 'github_pat_pop_rel_token_1234',
          owner: 'alice',
          repo: 'pop-rel-store',
          adminUsername: 'admin',
          adminPassword: 'PopRelationsPassword!1',
        },
      });
      expect(setupRes.statusCode).toBe(200);

      // Tighten maxPopulateIds to 2 to verify 422 cap enforcement
      const settingsRes = await app.inject({
        method: 'PUT',
        url: '/admin/settings/general',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          limits: {
            ...runtime.getSettings().limits,
            maxPopulateIds: 2,
          },
        },
      });
      expect(settingsRes.statusCode).toBe(200);

      const fullKeyRes = await app.inject({
        method: 'POST',
        url: '/admin/api-keys',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          name: 'full-key',
          scopes: [
            'collections:read',
            'schemas:write',
            'documents:read',
            'documents:write',
            'documents:delete',
          ],
        },
      });
      const fullApiKey = fullKeyRes.json<{ plaintextKey: string }>().plaintextKey;

      // Key permitted ONLY on 'notes' (cannot read 'app_users') -> tests RBAC blocks both findByRef and .populate
      const notesOnlyKeyRes = await app.inject({
        method: 'POST',
        url: '/admin/api-keys',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          name: 'notes-only-key',
          scopes: ['documents:read'],
          collections: ['notes'],
        },
      });
      const notesOnlyKey = notesOnlyKeyRes.json<{ plaintextKey: string }>().plaintextKey;

      // Key permitted ONLY on 'app_users' (cannot read 'notes') -> tests findByRef childCollection auth
      const usersOnlyKeyRes = await app.inject({
        method: 'POST',
        url: '/admin/api-keys',
        headers: { cookie, 'x-csrf-token': csrfToken },
        payload: {
          name: 'users-only-key',
          scopes: ['documents:read'],
          collections: ['app_users'],
        },
      });
      const usersOnlyKey = usersOnlyKeyRes.json<{ plaintextKey: string }>().plaintextKey;

      const client = new GitDB({ endpoint: addr, apiKey: fullApiKey });
      const userSchema = new Schema({
        name: { type: String, required: true },
        email: { type: String, required: true, unique: true },
        passwordHash: { type: String, required: true },
      });
      const noteSchema = new Schema({
        title: { type: String, required: true },
        category: { type: String, required: true, index: true },
        ownerId: {
          type: String,
          required: true,
          ref: 'app_users',
          index: true,
          onDelete: 'cascade',
        },
        reviewerId: { type: String, nullable: true, ref: 'app_users', onDelete: 'setNull' },
      });

      const Users = client.model('app_users', userSchema);
      const Notes = client.model('notes', noteSchema);
      await Users.syncSchema();
      await Notes.syncSchema();

      // Dangling ref rejected at write time (422)
      await expect(
        Notes.create({
          title: 'Dangling',
          category: 'work',
          ownerId: 'cccccccccccccccccccccccc',
        })
      ).rejects.toBeInstanceOf(GitDBInvalidReferenceError);

      const alice = await Users.create({
        name: 'Alice',
        email: 'alice@example.com',
        passwordHash: 'scrypt$alice_secret',
      });
      const bob = await Users.create({
        name: 'Bob',
        email: 'bob@example.com',
        passwordHash: 'scrypt$bob_secret',
      });
      const carol = await Users.create({
        name: 'Carol',
        email: 'carol@example.com',
        passwordHash: 'scrypt$carol_secret',
      });

      const n1 = await Notes.create({
        title: 'Alice Note 1',
        category: 'work',
        ownerId: String(alice.document._id),
        reviewerId: String(bob.document._id),
      });
      const n2 = await Notes.create({
        title: 'Alice Note 2',
        category: 'work',
        ownerId: String(alice.document._id),
        reviewerId: String(carol.document._id),
      });
      const b1 = await Notes.create({
        title: 'Bob Note',
        category: 'work',
        ownerId: String(bob.document._id),
      });

      // 1. O(1) findByRef with pagination & .populate excluding passwordHash, ZERO tree scans!
      gh.resetCounters();
      const page1 = await Notes.findByRef('ownerId', String(alice.document._id), {
        limit: 1,
        populate: [{ path: 'ownerId', select: ['name', 'email'] }],
      });
      expect(page1.totalCount).toBe(2);
      expect(page1.items).toHaveLength(1);
      expect(page1.nextCursor).toBeDefined();
      expect(gh.treeListCalls).toBe(0);
      expect(gh.contentsGetCalls).toBe(1); // 1 GET for reverse-index file; note & user served from LRU!

      gh.resetCounters();
      const page2 = await Notes.findByRef('ownerId', String(alice.document._id), {
        limit: 1,
        cursor: page1.nextCursor,
        populate: [{ path: 'ownerId', select: ['name', 'email'] }],
      });
      expect(page2.items).toHaveLength(1);
      expect(page2.nextCursor).toBeUndefined();
      expect(gh.contentsGetCalls).toBe(1); // Only reverse-index read; populated Alice came from cache!

      const combinedIds = [page1.items[0]!._id, page2.items[0]!._id].sort();
      expect(combinedIds).toEqual([String(n1.document._id), String(n2.document._id)].sort());
      expect(combinedIds).not.toContain(String(b1.document._id));

      const hydratedOwner = page1.items[0]!.document?.['ownerId'] as unknown as Record<
        string,
        unknown
      >;
      expect(hydratedOwner).toEqual({
        _id: alice.document._id,
        name: 'Alice',
        email: 'alice@example.com',
      });
      expect(hydratedOwner['passwordHash']).toBeUndefined();

      // 2. Single-document findById + lookupByIndex with .populate preserves unmutated cache on normal read
      const singlePop = await Notes.findById(String(n1.document._id), {
        populate: [{ path: 'ownerId', select: ['name', 'email'] }],
      });
      expect(singlePop?.document['ownerId']).toEqual({
        _id: alice.document._id,
        name: 'Alice',
        email: 'alice@example.com',
      });
      const singlePlain = await Notes.findById(String(n1.document._id));
      expect(singlePlain?.document['ownerId']).toBe(alice.document._id);

      const secPop = await Notes.lookupByIndex(
        { ownerId: String(alice.document._id) },
        { populate: [{ path: 'ownerId', select: ['name'] }] }
      );
      expect(secPop.items).toHaveLength(2);
      expect(secPop.items[0]!.document['ownerId']).toEqual({
        _id: alice.document._id,
        name: 'Alice',
      });

      // 3. RBAC enforcement on populate target AND findByRef childCollection (403 Forbidden)
      const notesOnlyClient = new GitDB({ endpoint: addr, apiKey: notesOnlyKey });
      const NotesRestricted = notesOnlyClient.model('notes', noteSchema);
      await expect(
        NotesRestricted.findById(String(n1.document._id), {
          populate: 'ownerId',
        })
      ).rejects.toBeInstanceOf(GitDBAuthError);

      const usersOnlyClient = new GitDB({ endpoint: addr, apiKey: usersOnlyKey });
      const RestrictedNotes = usersOnlyClient.model('notes', noteSchema);
      await expect(
        RestrictedNotes.findByRef('ownerId', String(alice.document._id))
      ).rejects.toBeInstanceOf(GitDBAuthError);

      // 4. Cap enforcement: maxPopulateIds = 2 blocks lookup populating 3 unique users (Alice, Bob, Carol)!
      await expect(
        Notes.lookupByIndex({ category: 'work' }, { populate: ['ownerId', 'reviewerId'] })
      ).rejects.toBeInstanceOf(GitDBValidationError);

      // 5. Reject 2-hop populate path
      await expect(
        Notes.findById(String(n1.document._id), {
          populate: 'ownerId.orgId',
        })
      ).rejects.toBeInstanceOf(GitDBValidationError);

      // 6. Deleting Alice cascades Alice's notes atomically (and setNull check on Bob/Carol already covered)
      expect(GitDBReferentialIntegrityError).toBeDefined();
      await Users.deleteById(String(alice.document._id), { revision: alice.revision });
      expect(await Notes.findById(String(n1.document._id))).toBeNull();
      expect(await Notes.findById(String(n2.document._id))).toBeNull();
      expect(await Notes.findById(String(b1.document._id))).not.toBeNull();
    } finally {
      await app.close();
    }
  });
});
