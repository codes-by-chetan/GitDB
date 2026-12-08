import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';
import { createExpressApp } from '../../examples/express/src/app.js';

interface BlobRecord {
  sha: string;
  contentBase64: string;
}

class ExpressTestGitHubMock {
  private server = createServer((req, res) => void this.handle(req, res));
  public baseUrl = '';
  private seq = 1;
  private commitSeq = 1;
  private headCommitSha = createHash('sha1').update('express-commit-1').digest('hex');
  private headTreeSha = createHash('sha1').update('express-tree-1').digest('hex');
  private files = new Map<string, BlobRecord>();
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Map<string, BlobRecord>>();
  private readonly commits = new Map<string, string>();

  constructor() {
    this.trees.set(this.headTreeSha, new Map());
    this.commits.set(this.headCommitSha, this.headTreeSha);
  }

  private sha1Hex(val: string): string {
    return createHash('sha1').update(val).digest('hex');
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
    const url = new URL(req.url ?? '/', this.baseUrl);
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/repos/alice/express-data' && method === 'GET') {
      this.send(res, 200, {
        name: 'express-data',
        full_name: 'alice/express-data',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/express-data/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.headCommitSha } });
      return;
    }

    if (path === '/repos/alice/express-data/git/refs/heads/main' && method === 'PATCH') {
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

    if (path === '/repos/alice/express-data/git/blobs' && method === 'POST') {
      const body = await this.readJson(req);
      const content = typeof body['content'] === 'string' ? body['content'] : '';
      const encoding = typeof body['encoding'] === 'string' ? body['encoding'] : 'utf8';
      const contentBase64 =
        encoding === 'base64' ? content : Buffer.from(content, 'utf8').toString('base64');
      const blobSha = this.sha1Hex(`blob-${++this.seq}-${contentBase64}`);
      this.blobs.set(blobSha, contentBase64);
      this.send(res, 201, { sha: blobSha });
      return;
    }

    if (path === '/repos/alice/express-data/git/trees' && method === 'POST') {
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
      const nextTreeSha = this.sha1Hex(`tree-${++this.commitSeq}`);
      this.trees.set(nextTreeSha, nextSnapshot);
      this.send(res, 201, { sha: nextTreeSha });
      return;
    }

    if (path === '/repos/alice/express-data/git/commits' && method === 'POST') {
      const body = await this.readJson(req);
      const treeSha = typeof body['tree'] === 'string' ? body['tree'] : '';
      const commitSha = this.sha1Hex(`commit-${++this.commitSeq}`);
      this.commits.set(commitSha, treeSha);
      this.send(res, 201, { sha: commitSha, tree: { sha: treeSha } });
      return;
    }

    if (path.startsWith('/repos/alice/express-data/git/commits/') && method === 'GET') {
      const requested = path.split('/').pop()!;
      this.send(res, 200, {
        sha: requested,
        tree: { sha: this.commits.get(requested) ?? this.headTreeSha },
      });
      return;
    }

    if (path.startsWith('/repos/alice/express-data/git/blobs/') && method === 'GET') {
      const requested = path.split('/').pop()!;
      const contentBase64 = this.blobs.get(requested);
      if (contentBase64 === undefined) {
        this.send(res, 404, { message: 'Not Found' });
        return;
      }
      this.send(res, 200, { content: contentBase64, encoding: 'base64' });
      return;
    }

    if (path.startsWith('/repos/alice/express-data/git/trees/') && method === 'GET') {
      const requestedSha = path.split('/').pop()!;
      const rootSha = this.headTreeSha;
      const shaToDir = new Map<string, string>([[rootSha, '']]);
      for (const f of this.files.keys()) {
        const parts = f.split('/');
        for (let i = 1; i < parts.length; i++) {
          const d = parts.slice(0, i).join('/');
          shaToDir.set(createHash('sha1').update(d).digest('hex'), d);
        }
      }
      const targetDir = shaToDir.get(requestedSha);
      if (targetDir === undefined) {
        this.send(res, 404, { message: 'Tree Not Found' });
        return;
      }
      const recursive = url.searchParams.get('recursive') === '1';
      const prefix = targetDir ? `${targetDir}/` : '';
      const tree: Array<{ path: string; type: 'blob' | 'tree'; sha: string }> = [];
      const seen = new Set<string>();

      for (const [f, rec] of this.files.entries()) {
        if (!f.startsWith(prefix)) continue;
        const rel = f.slice(prefix.length);
        if (recursive) {
          tree.push({ path: rel, type: 'blob', sha: rec.sha });
        } else {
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
      }
      this.send(res, 200, { sha: requestedSha, truncated: false, tree });
      return;
    }

    if (path.startsWith('/repos/alice/express-data/contents/')) {
      const filePath = path
        .slice('/repos/alice/express-data/contents/'.length)
        .split('/')
        .map(decodeURIComponent)
        .join('/');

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
        this.seq++;
        this.commitSeq++;
        const newSha = this.seq.toString(16).padStart(40, 'b');
        const cSha = this.commitSeq.toString(16).padStart(40, 'c');
        const contentBase64 = typeof body['content'] === 'string' ? body['content'] : '';
        this.blobs.set(newSha, contentBase64);
        this.files.set(filePath, {
          sha: newSha,
          contentBase64,
        });
        const tSha = this.sha1Hex(`tree-${this.commitSeq}`);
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
        if (!existing || existing.sha !== expected) {
          this.send(res, 409, { message: 'Conflict' });
          return;
        }
        this.files.delete(filePath);
        this.commitSeq++;
        const cSha = this.commitSeq.toString(16).padStart(40, 'c');
        const tSha = this.sha1Hex(`tree-${this.commitSeq}`);
        this.trees.set(tSha, new Map(this.files));
        this.commits.set(cSha, tSha);
        this.headCommitSha = cSha;
        this.headTreeSha = tSha;
        this.send(res, 200, {
          commit: {
            sha: cSha,
            tree: { sha: tSha },
          },
        });
        return;
      }
    }

    this.send(res, 404, { message: 'Not Found' });
  }
}

interface JsonEnvelope<T = Record<string, unknown>> {
  statusCode: number;
  success: boolean;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
}

describe('Express layered example app + interactive UI + GitDB integration', () => {
  const gh = new ExpressTestGitHubMock();
  let gitdbClose: (() => Promise<void>) | null = null;
  let expressClose: (() => Promise<void>) | null = null;
  let expressBaseUrl = '';
  let gitdbEndpointUrl = '';
  let expressApiKey = '';

  beforeAll(async () => {
    await gh.start();

    const { app: gitdbApp, runtime } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw: randomBytes(32).toString('hex'),
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
      },
    });
    await runtime.initializeFromEnvironment();
    await runtime.connectAndHydrateRepository({
      pat: 'github_pat_express_test_123',
      owner: 'alice',
      repo: 'express-data',
      initialAdmin: { username: 'admin', password: 'Password123!' },
    });

    const { plaintextKey } = await runtime.createApiKey({
      name: 'express-example-test',
      scopes: [
        'collections:read',
        'schemas:write',
        'documents:read',
        'documents:write',
        'documents:delete',
      ],
    });

    const gitdbEndpoint = await gitdbApp.listen({ port: 0, host: '127.0.0.1' });
    gitdbEndpointUrl = gitdbEndpoint;
    expressApiKey = plaintextKey;
    gitdbClose = () => gitdbApp.close();

    const { app: expressApp } = createExpressApp({
      envOverrides: {
        gitdbUrl: gitdbEndpoint,
        gitdbApiKey: plaintextKey,
        hasConfiguredApiKey: true,
        authSecret: randomBytes(32).toString('hex'),
        isEphemeralAuthSecret: false,
      },
    });

    const server = await new Promise<ReturnType<typeof expressApp.listen>>((resolve) => {
      const s = expressApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    if (!addr || typeof addr !== 'object') {
      throw new Error('Failed to bind Express test server port.');
    }
    expressBaseUrl = `http://127.0.0.1:${addr.port}`;
    expressClose = () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
  });

  afterAll(async () => {
    if (expressClose) await expressClose();
    if (gitdbClose) await gitdbClose();
    await gh.stop();
  });

  it('serves the interactive UI and live GitDB health diagnostics', async () => {
    const htmlRes = await fetch(`${expressBaseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('x-powered-by')).toBeNull();
    expect(htmlRes.headers.get('content-security-policy')).toContain("default-src 'self'");
    const html = await htmlRes.text();
    expect(html).toContain('GitDB × Express Workbench');
    expect(html).toContain('/app.js');

    const jsRes = await fetch(`${expressBaseUrl}/app.js`);
    expect(jsRes.status).toBe(200);
    expect(await jsRes.text()).toContain('/api/v1/auth/login');

    const healthRes = await fetch(`${expressBaseUrl}/api/v1/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as JsonEnvelope<{
      gitdb: { status: string; repository: string; apiKeyConfigured: boolean };
    }>;
    expect(healthJson.success).toBe(true);
    expect(healthJson.data.gitdb.status).toBe('ready');
    expect(healthJson.data.gitdb.repository).toBe('alice/express-data');
    expect(healthJson.data.gitdb.apiKeyConfigured).toBe(true);
  });

  it('enforces validation, cookie/bearer auth, RBAC, ETag concurrency, and logout revocation', async () => {
    // 1. Unauthenticated request is rejected
    const unauthNotes = await fetch(`${expressBaseUrl}/api/v1/notes`);
    expect(unauthNotes.status).toBe(401);

    // 2. Register validation failure returns structured 400
    const badReg = await fetch(`${expressBaseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'bad', password: 'short' }),
    });
    expect(badReg.status).toBe(400);

    // 3. Fire 3 concurrent registrations with the same email; serialized lock ensures only 1 user is created
    const concurrentRegistrations = await Promise.all(
      [1, 2, 3].map(() =>
        fetch(`${expressBaseUrl}/api/v1/auth/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: 'Alice Admin',
            email: 'alice@example.com',
            password: 'StrongPassword1!',
            bio: 'First admin user',
          }),
        })
      )
    );
    const statuses = concurrentRegistrations.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409]);

    const adminRegRes = concurrentRegistrations.find((r) => r.status === 201)!;
    const adminCookieHeader = adminRegRes.headers.get('set-cookie') ?? '';
    expect(adminCookieHeader).toContain('gitdb_example_session=');
    expect(adminCookieHeader).toContain('HttpOnly');
    const adminCookie = adminCookieHeader.split(';')[0]!;

    const adminRegJson = (await adminRegRes.json()) as JsonEnvelope<{
      user: { id: string; role: string; passwordHash?: unknown; activeTokenIds?: unknown };
      accessToken: string;
      isFirstAdmin: boolean;
    }>;
    expect(adminRegJson.data.user.role).toBe('admin');
    expect(adminRegJson.data.isFirstAdmin).toBe(true);
    expect(adminRegJson.data.user.passwordHash).toBeUndefined();
    expect(adminRegJson.data.user.activeTokenIds).toBeUndefined();

    // 4. Verify HttpOnly cookie works on GET /api/v1/auth/me
    const meCookieRes = await fetch(`${expressBaseUrl}/api/v1/auth/me`, {
      headers: { cookie: adminCookie },
    });
    expect(meCookieRes.status).toBe(200);

    // 5. Register second user (member role) & verify RBAC denial on admin routes
    const memberRegRes = await fetch(`${expressBaseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Bob Member',
        email: 'bob@example.com',
        password: 'StrongPassword2!',
      }),
    });
    expect(memberRegRes.status).toBe(201);
    const memberJson = (await memberRegRes.json()) as JsonEnvelope<{
      user: { id: string; role: string; revision: string };
      accessToken: string;
    }>;
    expect(memberJson.data.user.role).toBe('member');
    const memberToken = memberJson.data.accessToken;

    const memberListUsersRes = await fetch(`${expressBaseUrl}/api/v1/users`, {
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(memberListUsersRes.status).toBe(403);

    const memberAllNotesRes = await fetch(`${expressBaseUrl}/api/v1/notes?scope=all`, {
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(memberAllNotesRes.status).toBe(403);

    // 6. Notes CRUD lifecycle + ETag / If-Match optimistic concurrency + owner isolation
    const createNoteRes = await fetch(`${expressBaseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${adminRegJson.data.accessToken}`,
      },
      body: JSON.stringify({
        title: 'Express Architecture Note',
        content: 'Testing optimistic locks with GitDB',
        tag: 'work',
      }),
    });
    expect(createNoteRes.status).toBe(201);
    const createdNoteJson = (await createNoteRes.json()) as JsonEnvelope<{
      note: { id: string; revision: string; title: string };
    }>;
    const noteId = createdNoteJson.data.note.id;
    const noteRev1 = createdNoteJson.data.note.revision;

    // Listing & single-note GET populate owner details cleanly without exposing passwordHash
    const listMineRes = await fetch(`${expressBaseUrl}/api/v1/notes?scope=mine`, {
      headers: { cookie: adminCookie },
    });
    expect(listMineRes.status).toBe(200);
    const listMineJson = (await listMineRes.json()) as JsonEnvelope<{
      items: Array<{
        id: string;
        ownerId: string;
        owner?: { _id: string; name?: string; email?: string; passwordHash?: unknown };
      }>;
    }>;
    expect(listMineJson.data.items).toHaveLength(1);
    expect(listMineJson.data.items[0]?.owner?.email).toBe('alice@example.com');
    expect(listMineJson.data.items[0]?.owner?.passwordHash).toBeUndefined();

    // Create a note owned by Bob to verify atomic cascade delete when Bob's user account is deleted
    const bobNoteRes = await fetch(`${expressBaseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${memberToken}`,
      },
      body: JSON.stringify({
        title: 'Bob Cascade Note',
        content: 'Will be removed atomically when Bob is deleted',
      }),
    });
    expect(bobNoteRes.status).toBe(201);
    const bobNoteId = ((await bobNoteRes.json()) as JsonEnvelope<{ note: { id: string } }>).data
      .note.id;

    // Cross-user isolation: Bob cannot read Alice's note
    const bobReadAliceNote = await fetch(`${expressBaseUrl}/api/v1/notes/${noteId}`, {
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(bobReadAliceNote.status).toBe(403);

    // Stale ETag update returns 412 Precondition Failed
    const staleUpdateRes = await fetch(`${expressBaseUrl}/api/v1/notes/${noteId}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: adminCookie,
        'if-match': '"0000000000000000000000000000000000000000"',
      },
      body: JSON.stringify({ title: 'Should Fail' }),
    });
    expect(staleUpdateRes.status).toBe(412);

    // Valid If-Match update succeeds and rotates revision
    const validUpdateRes = await fetch(`${expressBaseUrl}/api/v1/notes/${noteId}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: adminCookie,
        'if-match': `"${noteRev1}"`,
      },
      body: JSON.stringify({ title: 'Express Architecture v2', status: 'archived' }),
    });
    expect(validUpdateRes.status).toBe(200);
    const updatedNoteJson = (await validUpdateRes.json()) as JsonEnvelope<{
      note: { revision: string; title: string; status: string };
    }>;
    expect(updatedNoteJson.data.note.title).toBe('Express Architecture v2');
    expect(updatedNoteJson.data.note.status).toBe('archived');
    const noteRev2 = updatedNoteJson.data.note.revision;
    expect(noteRev2).not.toBe(noteRev1);

    // Admin lists all users & suspends Bob
    const adminUsersRes = await fetch(`${expressBaseUrl}/api/v1/users`, {
      headers: { cookie: adminCookie },
    });
    expect(adminUsersRes.status).toBe(200);
    const adminUsersJson = (await adminUsersRes.json()) as JsonEnvelope<{
      items: Array<{ id: string; email: string }>;
    }>;
    expect(adminUsersJson.data.items).toHaveLength(2);

    const suspendBobRes = await fetch(
      `${expressBaseUrl}/api/v1/users/${memberJson.data.user.id}/status`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          cookie: adminCookie,
        },
        body: JSON.stringify({ status: 'suspended' }),
      }
    );
    expect(suspendBobRes.status).toBe(200);

    // Bob's previously issued token is now blocked (403 suspended)
    const bobBlockedRes = await fetch(`${expressBaseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(bobBlockedRes.status).toBe(403);

    // Delete note with current revision
    const deleteNoteRes = await fetch(`${expressBaseUrl}/api/v1/notes/${noteId}`, {
      method: 'DELETE',
      headers: {
        cookie: adminCookie,
        'if-match': `"${noteRev2}"`,
      },
    });
    expect(deleteNoteRes.status).toBe(200);

    // Deleting Bob's user account cascades deletion of Bob's note in GitDB cleanly
    const deleteBobRes = await fetch(`${expressBaseUrl}/api/v1/users/${memberJson.data.user.id}`, {
      method: 'DELETE',
      headers: { cookie: adminCookie },
    });
    expect(deleteBobRes.status).toBe(200);
    const bobNoteAfterDelete = await fetch(`${expressBaseUrl}/api/v1/notes/${bobNoteId}`, {
      headers: { cookie: adminCookie },
    });
    expect(bobNoteAfterDelete.status).toBe(404);

    // Logout revokes current admin session token immediately
    const logoutRes = await fetch(`${expressBaseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { cookie: adminCookie },
    });
    expect(logoutRes.status).toBe(200);

    const afterLogoutMe = await fetch(`${expressBaseUrl}/api/v1/auth/me`, {
      headers: { cookie: adminCookie },
    });
    expect(afterLogoutMe.status).toBe(401);

    // Concurrent duplicate registration across two independent Express instances rejects 409 at DB level
    const secondaryExpress = createExpressApp({
      envOverrides: {
        gitdbUrl: gitdbEndpointUrl,
        gitdbApiKey: expressApiKey,
        hasConfiguredApiKey: true,
        authSecret: randomBytes(32).toString('hex'),
        isEphemeralAuthSecret: false,
      },
    });
    const [racePrimary, raceSecondary] = await Promise.allSettled([
      fetch(`${expressBaseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Race Primary',
          email: 'CrossInstance@Example.com',
          password: 'Password123!',
        }),
      }).then((r) => r.status),
      secondaryExpress.services.authService.register({
        name: 'Race Secondary',
        email: 'crossinstance@example.com',
        password: 'Password123!',
      }),
    ]);

    const primaryWon = racePrimary.status === 'fulfilled' && racePrimary.value === 201;
    const secondaryWon = raceSecondary.status === 'fulfilled';
    expect(Number(primaryWon) + Number(secondaryWon)).toBe(1);
    if (primaryWon) {
      expect(raceSecondary.status).toBe('rejected');
    } else {
      expect(racePrimary.status === 'fulfilled' ? racePrimary.value : 0).toBe(409);
    }
  });
});
