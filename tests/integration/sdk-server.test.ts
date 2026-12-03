import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitDB, GitDBPreconditionError, Schema } from '@gitdb/client';
import { createGitDBApp } from '../../apps/server/src/app.js';

interface BlobRecord {
  sha: string;
  contentBase64: string;
}

class SdkTestGitHubMock {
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

    if (path === '/repos/alice/sdk-data' && method === 'GET') {
      this.send(res, 200, {
        name: 'sdk-data',
        full_name: 'alice/sdk-data',
        private: true,
        default_branch: 'main',
        owner: { login: 'alice' },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (path === '/repos/alice/sdk-data/git/ref/heads/main' && method === 'GET') {
      this.send(res, 200, { object: { sha: this.commitSeq.toString(16).padStart(40, 'c') } });
      return;
    }

    if (path.startsWith('/repos/alice/sdk-data/git/commits/') && method === 'GET') {
      this.send(res, 200, {
        sha: this.commitSeq.toString(16).padStart(40, 'c'),
        tree: { sha: this.commitSeq.toString(16).padStart(40, 'f') },
      });
      return;
    }

    if (path.startsWith('/repos/alice/sdk-data/git/trees/') && method === 'GET') {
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

    if (path.startsWith('/repos/alice/sdk-data/contents/')) {
      const filePath = path
        .slice('/repos/alice/sdk-data/contents/'.length)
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

describe('@gitdb/client + Fastify server integration', () => {
  const gh = new SdkTestGitHubMock();

  beforeAll(async () => {
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
  });

  it('runs complete typed CRUD lifecycle over live HTTP against Fastify server', async () => {
    const { app, runtime } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw: randomBytes(32).toString('hex'),
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
      },
    });

    await runtime.initializeFromEnvironment();
    await runtime.connectAndHydrateRepository({
      pat: 'github_pat_sdk_test_999',
      owner: 'alice',
      repo: 'sdk-data',
      initialAdmin: { username: 'admin', password: 'Password123!' },
    });

    const userSchema = new Schema({
      name: { type: String, required: true },
      revision: { type: Number, default: 1 },
    });
    await runtime.saveCollectionSchema('users', userSchema);

    const { plaintextKey } = await runtime.createApiKey({
      name: 'sdk-test',
      scopes: ['collections:read', 'documents:read', 'documents:write', 'documents:delete'],
    });

    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    const db = new GitDB({ endpoint, apiKey: plaintextKey });
    const User = db.model('users', userSchema);

    const readiness = await db.healthReady();
    expect(readiness.repository).toBe('alice/sdk-data');

    const created = await User.create({ name: 'Ada', revision: 7 });
    const id = created.document._id;
    expect(created.document.revision).toBe(7);
    expect(created.revision).toMatch(/^[0-9a-f]{40}$/);

    const fetched = await User.findById(id);
    expect(fetched?.document.name).toBe('Ada');
    expect(fetched?.revision).toBe(created.revision);

    // Stale revision fails cleanly with GitDBPreconditionError
    await expect(
      User.updateById(
        id,
        { name: 'Stale' },
        { revision: '0000000000000000000000000000000000000000' }
      )
    ).rejects.toBeInstanceOf(GitDBPreconditionError);

    const updated = await User.updateById(
      id,
      { name: 'Ada Lovelace', revision: 8 },
      { revision: created.revision }
    );
    expect(updated.document.name).toBe('Ada Lovelace');
    expect(updated.document.revision).toBe(8);
    expect(updated.revision).not.toBe(created.revision);

    const listed = await User.list({ limit: 10, includeValues: true });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.document?.name).toBe('Ada Lovelace');

    const deleted = await User.deleteById(id, { revision: updated.revision });
    expect(deleted.deleted).toBe(true);
    expect(await User.findById(id)).toBeNull();

    await app.close();
  });
});
