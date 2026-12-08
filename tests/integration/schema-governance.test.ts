import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';

class GovernanceMockGitHub {
  private readonly files = new Map<string, { sha: string; contentBase64: string }>();
  private seq = 1;
  private commitSeq = 1;
  private server = createServer((req, res) => {
    void this.handle(req, res);
  });
  public baseUrl = '';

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

    if (path === '/repos/alice/gov-store' && method === 'GET') {
      this.send(res, 200, {
        name: 'gov-store',
        full_name: 'alice/gov-store',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/gov-store/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.commitSeq.toString(16).padStart(40, 'c') } });
      return;
    }

    const commitMatch = /^\/repos\/alice\/gov-store\/git\/commits\/(.+)$/.exec(path);
    if (commitMatch && method === 'GET') {
      this.send(res, 200, {
        sha: commitMatch[1],
        tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') },
      });
      return;
    }

    const treeMatch = /^\/repos\/alice\/gov-store\/git\/trees\/(.+)$/.exec(path);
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
      const recursive = url.searchParams.get('recursive') === '1';
      const tree: Array<{ path: string; type: 'blob' | 'tree'; sha: string }> = [];
      const seen = new Set<string>();
      for (const [f, rec] of this.files.entries()) {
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

    const contentsMatch = /^\/repos\/alice\/gov-store\/contents\/(.+)$/.exec(path);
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

describe('Schema v2 normalization, immutability, strict schemaMode & audit (US-023)', () => {
  const gh = new GovernanceMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('enforces DB-level normalization, immutable fields, strict schemaMode, and bounded schema audit', async () => {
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
        pat: 'github_pat_gov_test_token_1234',
        owner: 'alice',
        repo: 'gov-store',
        adminUsername: 'admin',
        adminPassword: 'GovernancePassword!1',
      },
    });
    expect(setupRes.statusCode).toBe(200);

    // Create a legacy-like doc BEFORE attaching strict schema rules so we can audit historical drift later!
    const keyRes = await app.inject({
      method: 'POST',
      url: '/admin/api-keys',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        name: 'gov-runner',
        scopes: ['collections:read', 'documents:read', 'documents:write', 'documents:delete'],
      },
    });
    expect(keyRes.statusCode).toBe(201);
    const apiKey = keyRes.json<{ plaintextKey: string }>().plaintextKey;

    const createUnregistered = await app.inject({
      method: 'POST',
      url: '/api/v1/collections/members/documents',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { email: 'not-an-email', age: 12.5 },
    });
    expect(createUnregistered.statusCode).toBe(201);
    const legacyId = String(createUnregistered.json<{ document: { _id: string } }>().document._id);

    // Now register Schema v2 with trim/lowercase, format:email, integer, immutable email
    const membersSchema = new Schema({
      email: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
        format: 'email',
        immutable: true,
      },
      age: { type: Number, integer: true, min: 18 },
    });

    const saveSchemaRes = await app.inject({
      method: 'PUT',
      url: '/admin/databases/default/collections/members/schema',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: membersSchema.toSerializableSchema(),
    });
    expect(saveSchemaRes.statusCode).toBe(200);

    // Create valid normalized doc
    const validCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/collections/members/documents',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { email: '  USER@Example.COM ', age: 25 },
    });
    expect(validCreate.statusCode).toBe(201);
    const createdBody = validCreate.json<{ document: Record<string, unknown>; revision: string }>();
    expect(createdBody.document['email']).toBe('user@example.com');
    const docId = String(createdBody.document['_id']);

    // Mutating immutable field on PATCH -> 422 immutable_field
    const badPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/collections/members/documents/${docId}`,
      headers: {
        authorization: `Bearer ${apiKey}`,
        'if-match': createdBody.revision,
      },
      payload: { email: 'hacked@example.com' },
    });
    expect(badPatch.statusCode).toBe(422);
    expect(badPatch.body).toContain('immutable_field');

    // Keeping same normalized immutable value on PUT -> 200
    const goodPut = await app.inject({
      method: 'PUT',
      url: `/api/v1/collections/members/documents/${docId}`,
      headers: {
        authorization: `Bearer ${apiKey}`,
        'if-match': createdBody.revision,
      },
      payload: { email: '  user@example.com ', age: 26 },
    });
    expect(goodPut.statusCode).toBe(200);

    // Audit endpoint catches legacy historical invalid doc while counting valid doc
    const auditRes = await app.inject({
      method: 'POST',
      url: '/admin/databases/default/collections/members/validate',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { maxDocuments: 50 },
    });
    expect(auditRes.statusCode).toBe(200);
    const auditJson = auditRes.json<{
      scanned: number;
      validCount: number;
      invalidCount: number;
      invalidSamples: Array<{ _id: string }>;
    }>();
    expect(auditJson.scanned).toBe(2);
    expect(auditJson.validCount).toBe(1);
    expect(auditJson.invalidCount).toBe(1);
    expect(auditJson.invalidSamples[0]?._id).toBe(legacyId);

    // Switch default database to schemaMode: 'strict' -> unregistered collections rejected 422 SCHEMA_REQUIRED
    const strictRes = await app.inject({
      method: 'PATCH',
      url: '/admin/databases/default',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { schemaMode: 'strict' },
    });
    expect(strictRes.statusCode).toBe(200);

    const unregisteredWrite = await app.inject({
      method: 'POST',
      url: '/api/v1/collections/unregistered_col/documents',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { anything: true },
    });
    expect(unregisteredWrite.statusCode).toBe(422);
    expect(unregisteredWrite.body).toContain('SCHEMA_REQUIRED');

    await app.close();
  });
});
