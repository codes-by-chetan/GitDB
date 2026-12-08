import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Schema } from '@gitdb/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';
import { GitDB, GitDBAuthError } from '../../packages/client/src/index.js';

class HooksSyncMockGitHub {
  public readonly files = new Map<string, { sha: string; contentBase64: string }>();
  public putCalls = 0;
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

    if (path === '/repos/alice/hooks-store' && method === 'GET') {
      this.send(res, 200, {
        name: 'hooks-store',
        full_name: 'alice/hooks-store',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/hooks-store/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.commitSeq.toString(16).padStart(40, 'c') } });
      return;
    }

    const commitMatch = /^\/repos\/alice\/hooks-store\/git\/commits\/(.+)$/.exec(path);
    if (commitMatch && method === 'GET') {
      this.send(res, 200, {
        sha: commitMatch[1],
        tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') },
      });
      return;
    }

    const treeMatch = /^\/repos\/alice\/hooks-store\/git\/trees\/(.+)$/.exec(path);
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
      const tree: Array<{ path: string; type: 'blob' | 'tree'; sha: string }> = [];
      const seen = new Set<string>();
      for (const [f, rec] of this.files.entries()) {
        if (!f.startsWith(prefix)) continue;
        const rel = f.slice(prefix.length);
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

    const contentsMatch = /^\/repos\/alice\/hooks-store\/contents\/(.+)$/.exec(path);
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
        this.putCalls += 1;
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

describe('Scoped Schema Sync (schemas:write) & Mongoose pre/post Model Hooks (US-024)', () => {
  const gh = new HooksSyncMockGitHub();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('syncs schemas safely via schemas:write, enforces them on raw HTTP & restarts, and executes pre/post hooks', async () => {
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
        pat: 'github_pat_hooks_sync_token_1234',
        owner: 'alice',
        repo: 'hooks-store',
        adminUsername: 'admin',
        adminPassword: 'HooksSyncPassword!1',
      },
    });
    expect(setupRes.statusCode).toBe(200);

    // Issue read/write key WITHOUT schemas:write and a key WITH schemas:write
    const noSchemaKeyRes = await app.inject({
      method: 'POST',
      url: '/admin/api-keys',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        name: 'no-schema-sync',
        scopes: ['collections:read', 'documents:read', 'documents:write'],
      },
    });
    const noSchemaKey = noSchemaKeyRes.json<{ plaintextKey: string }>().plaintextKey;

    const schemaSyncKeyRes = await app.inject({
      method: 'POST',
      url: '/admin/api-keys',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        name: 'with-schema-sync',
        scopes: ['collections:read', 'documents:read', 'documents:write', 'schemas:write'],
      },
    });
    const schemaSyncKey = schemaSyncKeyRes.json<{ plaintextKey: string }>().plaintextKey;

    const hookTrace: string[] = [];
    const postSchema = new Schema({
      email: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
        format: 'email',
        immutable: true,
      },
      title: { type: String, required: true, trim: true },
      slug: { type: String },
    })
      .pre('validate', (ctx) => {
        hookTrace.push('pre:validate');
        if (ctx.document && !ctx.document['slug'] && typeof ctx.document['title'] === 'string') {
          ctx.document['slug'] = ctx.document['title'].trim().toLowerCase().replace(/\s+/g, '-');
        }
      })
      .pre('save', (ctx) => {
        hookTrace.push('pre:save');
        if (ctx.document?.['title'] === 'ABORT_ME') {
          throw new Error('aborted_before_http');
        }
      })
      .post('save', (ctx) => {
        hookTrace.push(`post:save:${String(ctx.document?.['slug'])}`);
      })
      .post('findOne', (ctx) => {
        hookTrace.push(`post:findOne:${ctx.result !== null}`);
      });

    // Missing schemas:write receives 403 Forbidden
    const unprivilegedClient = new GitDB({
      endpoint: addr,
      apiKey: noSchemaKey,
      database: 'blog_app',
    });
    unprivilegedClient.model('posts', postSchema);
    await expect(unprivilegedClient.syncSchemas()).rejects.toSatisfy(
      (err: unknown) => err instanceof GitDBAuthError && err.status === 403
    );

    // Authorized schemas:write syncs cleanly to .gitdb/databases/blog_app/schemas/posts.json
    const privilegedClient = new GitDB({
      endpoint: addr,
      apiKey: schemaSyncKey,
      database: 'blog_app',
    });
    const Posts = privilegedClient.model('posts', postSchema);

    const syncFirst = await privilegedClient.syncSchemas();
    expect(syncFirst.created).toEqual(['posts']);
    expect(syncFirst.unchanged).toEqual([]);

    // Syncing same schema again skips Git write cleanly (zero extra commits!)
    const putsBeforeIdempotent = gh.putCalls;
    const syncSecond = await privilegedClient.syncSchemas();
    expect(syncSecond.unchanged).toEqual(['posts']);
    expect(syncSecond.drift).toEqual([]);
    expect(gh.putCalls).toBe(putsBeforeIdempotent);

    // Pre-save error aborts BEFORE any network call
    const putsBeforeAbort = gh.putCalls;
    await expect(Posts.create({ email: 'a@example.com', title: 'ABORT_ME' })).rejects.toThrow(
      'aborted_before_http'
    );
    expect(gh.putCalls).toBe(putsBeforeAbort);
    hookTrace.length = 0;

    // Normal create runs pre:validate -> client normalize -> pre:save -> HTTP -> post:save
    const created = await Posts.create({
      email: '  AUTHOR@Example.COM  ',
      title: 'Hello World Guide',
    });
    expect(created.document['email']).toBe('author@example.com');
    expect(created.document['slug']).toBe('hello-world-guide');

    const fetched = await Posts.findById(created.document._id);
    expect(fetched?.document['email']).toBe('author@example.com');
    expect(hookTrace).toEqual([
      'pre:validate',
      'pre:save',
      'post:save:hello-world-guide',
      'post:findOne:true',
    ]);

    // Raw HTTP call (bypassing SDK) enforces server-synced v2 validation & immutability
    const rawInvalidRes = await fetch(
      `${addr}/api/v1/databases/blog_app/collections/posts/documents`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${noSchemaKey}`,
        },
        body: JSON.stringify({ email: 'not-an-email', title: 'Bad' }),
      }
    );
    expect(rawInvalidRes.status).toBe(422);

    const rawImmutableRes = await fetch(
      `${addr}/api/v1/databases/blog_app/collections/posts/documents/${created.document._id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${noSchemaKey}`,
          'If-Match': created.revision,
        },
        body: JSON.stringify({ email: 'changed@example.com' }),
      }
    );
    expect(rawImmutableRes.status).toBe(422);

    await app.close();

    // Cold-start restart automatically reloads synced schema from .gitdb/databases/blog_app/schemas/posts.json
    const { app: restartedApp, runtime: restartedRuntime } = createGitDBApp({
      runtimeOptions: {
        envPat: 'github_pat_hooks_sync_token_1234',
        envOwner: 'alice',
        envRepo: 'hooks-store',
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
      },
    });
    await restartedRuntime.initializeFromEnvironment();
    const afterRestart = await restartedApp.inject({
      method: 'GET',
      url: '/api/v1/databases/blog_app/collections/posts/schema',
      headers: { authorization: `Bearer ${noSchemaKey}` },
    });
    expect(afterRestart.statusCode).toBe(200);
    expect(afterRestart.json<{ schema: { version: number } }>().schema.version).toBe(2);
    await restartedApp.close();
  });
});
