import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';
import { GitDB } from '../../packages/client/src/index.js';
import {
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  DocumentLRU,
  GitDBEngine,
  IdempotencyManager,
  KeyedAsyncLockManager,
  RepoCommitCoordinator,
  RepositoryStateTracker,
  SchemaRegistry,
  ScopedDocumentCache,
  UniqueConstraintError,
} from '@gitdb/core';
import { GitCliRunner, LocalGitStorageProvider } from '@gitdb/provider-local-git';

function sha1Hex(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

interface StoredMockFile {
  sha: string;
  contentBase64: string;
}

class UniqueMockGitHub {
  public files = new Map<string, StoredMockFile>();
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Map<string, StoredMockFile>>();
  private readonly commits = new Map<string, string>();
  private readonly subtreeLookup = new Map<string, { rootTreeSha: string; dir: string }>();
  private seq = 1;
  private commitSeq = 1;
  private headCommitSha = sha1Hex('commit-1');
  private headTreeSha = sha1Hex('tree-1');
  public blobCreateCalls = 0;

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

  public injectFile(path: string, jsonOrText: string): void {
    const sha = sha1Hex(`inject-${++this.seq}-${path}`);
    this.files.set(path, {
      sha,
      contentBase64: Buffer.from(jsonOrText, 'utf8').toString('base64'),
    });
    this.commitSeq += 1;
    this.headCommitSha = sha1Hex(`commit-${this.commitSeq}`);
    this.headTreeSha = sha1Hex(`tree-${this.commitSeq}`);
    this.trees.set(this.headTreeSha, new Map(this.files));
    this.commits.set(this.headCommitSha, this.headTreeSha);
  }

  public removeFile(path: string): void {
    this.files.delete(path);
    this.commitSeq += 1;
    this.headCommitSha = sha1Hex(`commit-${this.commitSeq}`);
    this.headTreeSha = sha1Hex(`tree-${this.commitSeq}`);
    this.trees.set(this.headTreeSha, new Map(this.files));
    this.commits.set(this.headCommitSha, this.headTreeSha);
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

    if (path === '/repos/alice/uniq-store' && method === 'GET') {
      this.send(res, 200, {
        name: 'uniq-store',
        full_name: 'alice/uniq-store',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/uniq-store/branches/main' && method === 'GET') {
      this.send(res, 200, { name: 'main', commit: { sha: this.headCommitSha } });
      return;
    }

    if (path === '/repos/alice/uniq-store/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }

    if (path === '/repos/alice/uniq-store/git/refs/heads/main' && method === 'PATCH') {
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

    if (path === '/repos/alice/uniq-store/git/blobs' && method === 'POST') {
      this.blobCreateCalls += 1;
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

    if (path === '/repos/alice/uniq-store/git/trees' && method === 'POST') {
      const body = await this.readJson(req);
      const baseTreeSha =
        typeof body['base_tree'] === 'string' ? body['base_tree'] : this.headTreeSha;
      const baseSnapshot = this.trees.get(baseTreeSha) ?? this.files;
      const nextSnapshot = new Map(baseSnapshot);
      const entries = Array.isArray(body['tree'])
        ? (body['tree'] as Array<{ path: string; sha: string | null }>)
        : [];
      for (const entry of entries) {
        if (entry.sha === null) {
          nextSnapshot.delete(entry.path);
        } else {
          const contentBase64 = this.blobs.get(entry.sha) ?? '';
          nextSnapshot.set(entry.path, { sha: entry.sha, contentBase64 });
        }
      }
      const nextTreeSha = sha1Hex(`tree-${++this.commitSeq}`);
      this.trees.set(nextTreeSha, nextSnapshot);
      this.send(res, 201, { sha: nextTreeSha });
      return;
    }

    if (path === '/repos/alice/uniq-store/git/commits' && method === 'POST') {
      const body = await this.readJson(req);
      const treeSha = typeof body['tree'] === 'string' ? body['tree'] : '';
      const commitSha = sha1Hex(`commit-${++this.commitSeq}`);
      this.commits.set(commitSha, treeSha);
      this.send(res, 201, { sha: commitSha, tree: { sha: treeSha } });
      return;
    }

    const commitGetMatch = /^\/repos\/alice\/uniq-store\/git\/commits\/(.+)$/.exec(path);
    if (commitGetMatch && method === 'GET') {
      const treeSha = this.commits.get(commitGetMatch[1]!) ?? this.headTreeSha;
      this.send(res, 200, { sha: commitGetMatch[1], tree: { sha: treeSha } });
      return;
    }

    const treeGetMatch = /^\/repos\/alice\/uniq-store\/git\/trees\/(.+)$/.exec(path);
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

    const blobGetMatch = /^\/repos\/alice\/uniq-store\/git\/blobs\/(.+)$/.exec(path);
    if (blobGetMatch && method === 'GET') {
      const contentBase64 = this.blobs.get(blobGetMatch[1]!);
      if (contentBase64 === undefined) {
        this.send(res, 404, { message: 'Not Found' });
        return;
      }
      this.send(res, 200, { content: contentBase64, encoding: 'base64' });
      return;
    }

    const contentsMatch = /^\/repos\/alice\/uniq-store\/contents\/(.+)$/.exec(path);
    if (contentsMatch) {
      const filePath = contentsMatch[1]!.split('/').map(decodeURIComponent).join('/');
      const refCommit = url.searchParams.get('ref');
      const sourceFiles =
        (refCommit ? this.trees.get(this.commits.get(refCommit) ?? '') : undefined) ?? this.files;

      if (method === 'GET') {
        const exact = sourceFiles.get(filePath);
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
        const entries = Array.from(sourceFiles.entries())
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
        this.send(res, existing ? 200 : 201, {
          content: { sha: newSha },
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

describe('Atomic Unique Constraints, Concurrency Races & Index Rebuild (US-025)', () => {
  const gh = new UniqueMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('enforces atomic single, caseInsensitive, sparse, compound unique keys across 10x races, updates, deletes, and rebuilds', async () => {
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
          pat: 'github_pat_unique_test_token_1234',
          owner: 'alice',
          repo: 'uniq-store',
          adminUsername: 'admin',
          adminPassword: 'UniqueTestPassword!1',
        },
      });
      expect(setupRes.statusCode).toBe(200);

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
      const userSchema = new Schema({
        name: { type: String, required: true },
        email: { type: String, required: true, unique: true, caseInsensitive: true },
        phone: { type: String, unique: true, sparse: true, nullable: true },
      });
      const User = db.model('users', userSchema);
      await User.syncSchema();

      // 1. 10x concurrent duplicate insert race -> strictly 1 wins, 9 fail with 409 UNIQUE_CONSTRAINT_VIOLATION
      const raceResults = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          app.inject({
            method: 'POST',
            url: '/api/v1/collections/users/documents',
            headers: { authorization: `Bearer ${apiKey}` },
            payload: {
              name: `User ${idx}`,
              email: idx % 2 === 0 ? 'race@example.com' : 'RACE@Example.COM',
            },
          })
        )
      );

      const created = raceResults.filter((r) => r.statusCode === 201);
      const conflicts = raceResults.filter((r) => r.statusCode === 409);
      expect(created).toHaveLength(1);
      expect(conflicts).toHaveLength(9);

      const winnerDoc = created[0]!.json<{ document: { _id: string }; revision: string }>();
      for (const c of conflicts) {
        const body = c.json<{
          error: {
            code: string;
            details: { indexName: string; fields: string[]; existingId?: string };
          };
        }>();
        expect(body.error.code).toBe('UNIQUE_CONSTRAINT_VIOLATION');
        expect(body.error.details.indexName).toBe('email_1');
        expect(body.error.details.fields).toEqual(['email']);
        expect(body.error.details.existingId).toBe(winnerDoc.document._id);
      }

      // 2. Patch non-unique field keeps index untouched (0 extra blob creates!)
      const blobsBeforeNonUniquePatch = gh.blobCreateCalls;
      const nonUniquePatchRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/collections/users/documents/${winnerDoc.document._id}`,
        headers: {
          authorization: `Bearer ${apiKey}`,
          'if-match': winnerDoc.revision,
        },
        payload: { name: 'Renamed Winner' },
      });
      expect(nonUniquePatchRes.statusCode).toBe(200);
      expect(gh.blobCreateCalls).toBe(blobsBeforeNonUniquePatch);
      const patchedWinner = nonUniquePatchRes.json<{ revision: string }>();

      // 3. Patching unique field frees old value and reserves new value atomically
      const rekeyRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/collections/users/documents/${winnerDoc.document._id}`,
        headers: {
          authorization: `Bearer ${apiKey}`,
          'if-match': patchedWinner.revision,
        },
        payload: { email: 'moved@example.com' },
      });
      expect(rekeyRes.statusCode).toBe(200);
      const rekeyedWinner = rekeyRes.json<{ revision: string }>();

      // Old email 'race@example.com' can now be claimed by another document
      const reclaimedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { name: 'New Owner', email: 'race@example.com' },
      });
      expect(reclaimedRes.statusCode).toBe(201);
      const reclaimedDoc = reclaimedRes.json<{ document: { _id: string }; revision: string }>();

      // Updating moved@example.com back to claimed race@example.com rejects 409 without mutating
      const collidePatch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/collections/users/documents/${winnerDoc.document._id}`,
        headers: {
          authorization: `Bearer ${apiKey}`,
          'if-match': rekeyedWinner.revision,
        },
        payload: { email: 'race@example.com' },
      });
      expect(collidePatch.statusCode).toBe(409);
      expect(collidePatch.json<{ error: { code: string } }>().error.code).toBe(
        'UNIQUE_CONSTRAINT_VIOLATION'
      );

      // 4. Deleting document atomically removes its unique marker so email becomes free again
      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/collections/users/documents/${reclaimedDoc.document._id}`,
        headers: {
          authorization: `Bearer ${apiKey}`,
          'if-match': reclaimedDoc.revision,
        },
      });
      expect(delRes.statusCode).toBe(200);

      const postDeleteCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { name: 'Post Delete Owner', email: 'race@example.com' },
      });
      expect(postDeleteCreate.statusCode).toBe(201);

      // 5. Sparse unique index allows multiple docs without phone, blocks duplicates when provided
      const noPhoneA = await User.create({ name: 'A', email: 'a@example.com', phone: null });
      const noPhoneB = await User.create({ name: 'B', email: 'b@example.com' });
      expect(noPhoneA.document._id).not.toBe(noPhoneB.document._id);

      const phoneOne = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { name: 'P1', email: 'p1@example.com', phone: '+15550001' },
      });
      expect(phoneOne.statusCode).toBe(201);

      const phoneDup = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { name: 'P2', email: 'p2@example.com', phone: '+15550001' },
      });
      expect(phoneDup.statusCode).toBe(409);

      // 6. Compound unique index [tenantId, slug]
      const pageSchema = new Schema({
        tenantId: { type: String, required: true },
        slug: { type: String, required: true },
        title: String,
      }).index({ tenantId: 1, slug: 1 }, { unique: true, name: 'tenant_slug' });
      const Page = db.model('pages', pageSchema);
      await Page.syncSchema();

      await Page.create({ tenantId: 't1', slug: 'home', title: 'T1 Home' });
      await Page.create({ tenantId: 't2', slug: 'home', title: 'T2 Home' });
      const compoundDup = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/pages/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { tenantId: 't1', slug: 'home', title: 'Dup' },
      });
      expect(compoundDup.statusCode).toBe(409);
      expect(
        compoundDup.json<{ error: { details: { fields: string[] } } }>().error.details.fields
      ).toEqual(['tenantId', 'slug']);

      // 7. Historical duplicate gating + rebuild endpoint (?dryRun=true then full rebuild)
      const legacyA = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/legacy_users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { email: 'dup@legacy.io', name: 'One' },
      });
      const legacyB = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/legacy_users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { email: 'dup@legacy.io', name: 'Two' },
      });
      expect(legacyA.statusCode).toBe(201);
      expect(legacyB.statusCode).toBe(201);

      const gatedSchema = new Schema({
        email: { type: String, required: true, unique: true },
        name: String,
      });
      const blockedSync = await app.inject({
        method: 'PUT',
        url: '/api/v1/collections/legacy_users/schema',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { schema: gatedSchema.toSerializableSchema() },
      });
      expect(blockedSync.statusCode).toBe(409);
      expect(blockedSync.json<{ error: { code: string } }>().error.code).toBe(
        'UNIQUE_CONSTRAINT_VIOLATION'
      );

      // Delete one duplicate -> schema sync succeeds AND auto-backfills missing marker immediately
      const bBody = legacyB.json<{ document: { _id: string }; revision: string }>();
      await app.inject({
        method: 'DELETE',
        url: `/api/v1/collections/legacy_users/documents/${bBody.document._id}`,
        headers: { authorization: `Bearer ${apiKey}`, 'if-match': bBody.revision },
      });

      const okSync = await app.inject({
        method: 'PUT',
        url: '/api/v1/collections/legacy_users/schema',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { schema: gatedSchema.toSerializableSchema() },
      });
      expect([200, 201]).toContain(okSync.statusCode);

      // Duplicate insert is blocked immediately after schema sync without manual rebuild
      const blockedRightAfterSync = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/legacy_users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { email: 'dup@legacy.io', name: 'Blocked Immediately' },
      });
      expect(blockedRightAfterSync.statusCode).toBe(409);
      expect(blockedRightAfterSync.json<{ error: { code: string } }>().error.code).toBe(
        'UNIQUE_CONSTRAINT_VIOLATION'
      );

      // Remove the backfilled marker manually + inject stale marker -> dryRun detects both & rebuild repairs
      const markerPath = [...gh.files.keys()].find((p) =>
        p.startsWith('.gitdb/databases/default/indexes/legacy_users/uniq_email')
      );
      expect(markerPath).toBeDefined();
      gh.removeFile(markerPath!);

      const stalePath = `.gitdb/databases/default/indexes/legacy_users/uniq_email/ff/${'f'.repeat(64)}.json`;
      gh.injectFile(
        stalePath,
        JSON.stringify({ version: 1, indexName: 'email', docId: 'stale', updatedAt: '2026-01-01' })
      );

      const dryRunRes = await app.inject({
        method: 'POST',
        url: '/admin/collections/legacy_users/indexes/rebuild?dryRun=true',
        headers: { cookie, 'x-csrf-token': csrfToken },
      });
      expect(dryRunRes.statusCode).toBe(200);
      const dryBody = dryRunRes.json<{
        dryRun: boolean;
        rebuilt: boolean;
        scannedDocuments: number;
        missingMarkers: string[];
        staleMarkers: string[];
        duplicates: unknown[];
      }>();
      expect(dryBody.dryRun).toBe(true);
      expect(dryBody.rebuilt).toBe(false);
      expect(dryBody.scannedDocuments).toBe(1);
      expect(dryBody.missingMarkers).toEqual([markerPath]);
      expect(dryBody.staleMarkers).toEqual([stalePath]);
      expect(dryBody.duplicates).toHaveLength(0);

      const rebuildRes = await app.inject({
        method: 'POST',
        url: '/admin/collections/legacy_users/indexes/rebuild',
        headers: { cookie, 'x-csrf-token': csrfToken },
      });
      expect(rebuildRes.statusCode).toBe(200);
      const rebuildBody = rebuildRes.json<{
        rebuilt: boolean;
        missingMarkers: string[];
        staleMarkers: string[];
      }>();
      expect(rebuildBody.rebuilt).toBe(true);
      expect(rebuildBody.missingMarkers).toEqual([markerPath]);
      expect(rebuildBody.staleMarkers).toEqual([stalePath]);
      expect(gh.files.has(stalePath)).toBe(false);
      expect(gh.files.has(rebuildBody.missingMarkers[0]!)).toBe(true);

      // Inserting duplicate now fails 409 because historical doc's marker was rebuilt
      const blockedAfterRebuild = await app.inject({
        method: 'POST',
        url: '/api/v1/collections/legacy_users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { email: 'dup@legacy.io', name: 'Blocked' },
      });
      expect(blockedAfterRebuild.statusCode).toBe(409);

      // 8. Scoped logical DB legacy doc created BEFORE SDK schema.syncSchema() is immediately protected
      const legacyNamedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/express_workbench/collections/app_users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { email: 'LegacyCase@Example.com', name: 'Original Owner' },
      });
      expect(legacyNamedRes.statusCode).toBe(201);
      const legacyNamedDoc = legacyNamedRes.json<{ document: { _id: string } }>().document;

      const workbenchDb = db.useDb('express_workbench');
      const AppUser = workbenchDb.model(
        'app_users',
        new Schema({
          email: { type: String, required: true, unique: true, caseInsensitive: true },
          name: { type: String, required: true },
        })
      );
      await AppUser.syncSchema({ strategy: 'update' });

      const caseDupRes = await app.inject({
        method: 'POST',
        url: '/api/v1/databases/express_workbench/collections/app_users/documents',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { email: 'legacycase@example.com', name: 'Duplicate Registration' },
      });
      expect(caseDupRes.statusCode).toBe(409);
      const caseDupBody = caseDupRes.json<{
        error: { code: string; details: { indexName: string; existingId?: string } };
      }>();
      expect(caseDupBody.error.code).toBe('UNIQUE_CONSTRAINT_VIOLATION');
      expect(caseDupBody.error.details.indexName).toBe('email_1');
      expect(caseDupBody.error.details.existingId).toBe(legacyNamedDoc._id);

      const listedWorkbenchDocs = await AppUser.list();
      expect(listedWorkbenchDocs.items).toHaveLength(1);
      expect(listedWorkbenchDocs.items[0]?._id).toBe(legacyNamedDoc._id);

      const indexedLegacy = await AppUser.findByUnique({ email: 'legacycase@example.com' });
      expect(indexedLegacy?.document._id).toBe(legacyNamedDoc._id);
    } finally {
      await app.close();
    }
  });

  it('enforces atomic unique markers and index rebuild via LocalGitStorageProvider against real git repo', async () => {
    const tempBase = mkdtempSync(join(tmpdir(), 'gitdb-unique-local-'));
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
        repo: 'uniq-local',
        branch: 'main',
        runner,
        getPat: () => 'github_pat_local_test',
        allowLocalFileProtocol: true,
      });

      const settings = createDefaultRepoSettings();
      const cache = new ScopedDocumentCache({
        lru: new DocumentLRU(4 * 1024 * 1024),
        scopeKey: 'alice/uniq-local:main',
        freshnessPolicy: settings.cache.freshnessPolicy,
        ttlMs: settings.cache.ttlMs,
      });
      const tracker = new RepositoryStateTracker({ provider: rawProvider, cache });
      const provider = tracker.wrapStorageProvider(rawProvider);
      const schemas = new SchemaRegistry();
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

      // Historical doc created before schema is registered
      await engine.createDocument('accounts', { handle: 'ada' });

      const accountSchema = new Schema({
        handle: { type: String, required: true, unique: true, caseInsensitive: true },
      });
      schemas.set('accounts', accountSchema);

      const rebuildRes = await engine.rebuildUniqueIndexes('accounts');
      expect(rebuildRes.rebuilt).toBe(true);
      expect(rebuildRes.missingMarkers).toHaveLength(1);

      await expect(engine.createDocument('accounts', { handle: 'ADA' })).rejects.toBeInstanceOf(
        UniqueConstraintError
      );

      const bob = await engine.createDocument('accounts', { handle: 'bob' });
      const deleted = await engine.deleteDocument('accounts', String(bob.document['_id']), {
        expectedRevision: bob.revision,
      });
      expect(deleted.commitSha).toBeDefined();

      // Re-claiming 'bob' after delete works cleanly on real local-git
      const bobAgain = await engine.createDocument('accounts', { handle: 'bob' });
      expect(bobAgain.document['handle']).toBe('bob');
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  }, 25_000);
});
