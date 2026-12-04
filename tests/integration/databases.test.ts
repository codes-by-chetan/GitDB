import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitDB, GitDBAuthError, GitDBValidationError, Schema } from '@gitdb/client';
import { createGitDBApp } from '../../apps/server/src/app.js';

interface BlobRecord {
  sha: string;
  contentBase64: string;
}

class DbTestGitHubMock {
  private server = createServer((req, res) => void this.handle(req, res));
  public baseUrl = '';
  private seq = 1;
  private commitSeq = 1;
  public readonly files = new Map<string, BlobRecord>();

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

    if (path === '/repos/alice/multidb-data' && method === 'GET') {
      this.send(res, 200, {
        name: 'multidb-data',
        full_name: 'alice/multidb-data',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/multidb-data/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.commitSeq.toString(16).padStart(40, 'c') } });
      return;
    }

    if (path.startsWith('/repos/alice/multidb-data/git/commits/') && method === 'GET') {
      this.send(res, 200, {
        sha: this.commitSeq.toString(16).padStart(40, 'c'),
        tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') },
      });
      return;
    }

    if (path.startsWith('/repos/alice/multidb-data/git/trees/') && method === 'GET') {
      const requestedSha = path.split('/').pop()!;
      const rootSha = this.commitSeq.toString(16).padStart(40, 'f');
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

    if (path.startsWith('/repos/alice/multidb-data/contents/')) {
      const filePath = path
        .slice('/repos/alice/multidb-data/contents/'.length)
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
        this.send(res, 200, {
          commit: {
            sha: this.commitSeq.toString(16).padStart(40, 'c'),
            tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') },
          },
        });
        return;
      }
    }

    this.send(res, 404, { message: 'Not Found' });
  }
}

describe('Logical Databases & @gitdb/client useDb integration (US-020)', () => {
  const gh = new DbTestGitHubMock();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('isolates collections, schemas, and API key scopes across logical databases while preserving default DB', async () => {
    const encryptionKeyRaw = randomBytes(32).toString('hex');
    const { app, runtime } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw,
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
      },
    });

    await runtime.initializeFromEnvironment();
    await runtime.connectAndHydrateRepository({
      pat: 'github_pat_multidb_test_999',
      owner: 'alice',
      repo: 'multidb-data',
      initialAdmin: { username: 'admin', password: 'Password123!' },
    });

    await runtime.createDatabase('tenant_a');
    await runtime.createDatabase('tenant_b');
    await runtime.createDatabase('temp_empty');

    // Distinct schemas for same collection name across databases
    const schemaA = new Schema({ label: { type: String, required: true } });
    const schemaB = new Schema({ score: { type: Number, required: true } });
    await runtime.saveCollectionSchema('users', schemaA, 'tenant_a');
    await runtime.saveCollectionSchema('users', schemaB, 'tenant_b');

    const { plaintextKey: allDbKey } = await runtime.createApiKey({
      name: 'all-dbs',
      scopes: ['collections:read', 'documents:read', 'documents:write', 'documents:delete'],
    });
    const { plaintextKey: scopedAKey } = await runtime.createApiKey({
      name: 'only-tenant-a',
      databases: ['tenant_a'],
      scopes: ['collections:read', 'documents:read', 'documents:write'],
    });

    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    const client = new GitDB({ endpoint, apiKey: allDbKey });

    const dbs = await client.listDatabases();
    expect(dbs.map((d) => d.name)).toEqual(['default', 'temp_empty', 'tenant_a', 'tenant_b']);

    const dbA = client.useDb('tenant_a');
    const dbB = client.useDb('tenant_b');

    const UsersA = dbA.model('users', schemaA);
    const UsersB = dbB.model('users', schemaB);
    const UsersDefault = client.model(
      'users',
      new Schema({ tag: { type: String, required: true } })
    );

    const docA = await UsersA.create({ label: 'alpha' });
    const docB = await UsersB.create({ score: 99 });
    const docDefault = await UsersDefault.create({ tag: 'legacy-default' });

    expect(docA.path.startsWith('databases/tenant_a/collections/users/')).toBe(true);
    expect(docB.path.startsWith('databases/tenant_b/collections/users/')).toBe(true);
    expect(docDefault.path.startsWith('collections/users/')).toBe(true);

    // Server-side schema mismatch across DB boundaries rejects with 422
    await expect(
      client
        .useDb('tenant_a')
        .model('users', schemaB)
        .create({ score: 10 }, { validateBeforeSend: false })
    ).rejects.toBeInstanceOf(GitDBValidationError);

    // Collections stay isolated per database
    expect((await dbA.listCollections()).map((c) => c.name)).toEqual(['users']);
    expect((await UsersA.list()).items).toHaveLength(1);
    expect((await UsersB.list()).items).toHaveLength(1);

    // Database-scoped API key blocks tenant_b and default
    const scopedClient = new GitDB({ endpoint, apiKey: scopedAKey });
    expect((await scopedClient.listDatabases()).map((d) => d.name)).toEqual(['tenant_a']);
    await expect(scopedClient.useDb('tenant_b').listCollections()).rejects.toBeInstanceOf(
      GitDBAuthError
    );

    // Empty temp database deletes cleanly; non-empty tenant_a throws error
    await expect(runtime.deleteDatabase('tenant_a')).rejects.toThrow();
    const deletedTemp = await runtime.deleteDatabase('temp_empty');
    expect(deletedTemp).toEqual({ deleted: true, name: 'temp_empty' });

    await app.close();

    // Cold-start restart hydrates multi-DB schemas and databases.json from mock GitHub repo
    const { app: appRestarted, runtime: runtimeRestarted } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw,
        envPat: 'github_pat_multidb_test_999',
        envOwner: 'alice',
        envRepo: 'multidb-data',
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
      },
    });
    await runtimeRestarted.initializeFromEnvironment();
    const dbsAfterRestart = await runtimeRestarted.listDatabasesSummary();
    expect(dbsAfterRestart.map((d) => d.name)).toEqual(['default', 'tenant_a', 'tenant_b']);
    expect(runtimeRestarted.schemas.has('users', 'tenant_a')).toBe(true);
    expect(runtimeRestarted.schemas.has('users', 'tenant_b')).toBe(true);

    const endpoint2 = await appRestarted.listen({ port: 0, host: '127.0.0.1' });
    const client2 = new GitDB({ endpoint: endpoint2, apiKey: allDbKey });
    const fetchedA = await client2
      .useDb('tenant_a')
      .model('users', schemaA)
      .findById(docA.document._id);
    expect(fetchedA?.document.label).toBe('alpha');
    await appRestarted.close();
  });
});
