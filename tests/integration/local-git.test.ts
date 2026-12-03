import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { ProbeEnv } from '@gitdb/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';
import { GracefulShutdownCoordinator } from '../../apps/server/src/lifecycle/shutdown.js';

const execFileAsync = promisify(execFile);

async function runBareGit(
  cwd: string | undefined,
  args: readonly string[]
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', [...args], {
    ...(cwd ? { cwd } : {}),
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
}

class BareGitBackedMockGitHub {
  private readonly server = createServer((req, res) => void this.handle(req, res));
  public baseUrl = '';
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly bareDir: string,
    private readonly mirrorWorkDir: string,
    private readonly owner: string,
    private readonly repo: string,
    private readonly branch = 'main'
  ) {}

  public async init(): Promise<void> {
    await mkdir(this.bareDir, { recursive: true });
    await mkdir(this.mirrorWorkDir, { recursive: true });
    await runBareGit(undefined, ['init', '--bare', '--initial-branch', this.branch, this.bareDir]);
    await runBareGit(undefined, ['clone', pathToFileURL(this.bareDir).href, this.mirrorWorkDir]);
    await runBareGit(this.mirrorWorkDir, ['config', 'user.name', 'GitDB Test Mock']);
    await runBareGit(this.mirrorWorkDir, ['config', 'user.email', 'mock@gitdb.test']);
    await writeFile(join(this.mirrorWorkDir, 'README.md'), '# GitDB Local-Git Test Repo\n', 'utf8');
    await runBareGit(this.mirrorWorkDir, ['add', 'README.md']);
    await runBareGit(this.mirrorWorkDir, ['commit', '-m', 'chore: initial commit']);
    await runBareGit(this.mirrorWorkDir, ['push', 'origin', `HEAD:refs/heads/${this.branch}`]);
  }

  public async start(): Promise<void> {
    await this.init();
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

  public async getHeadSha(): Promise<string> {
    const res = await runBareGit(this.bareDir, ['rev-parse', `refs/heads/${this.branch}`]);
    return res.stdout.trim();
  }

  private async enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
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

  private async getBlobInfoAtHead(
    relPath: string
  ): Promise<{ sha: string; contentBase64: string } | null> {
    try {
      const typeRes = await runBareGit(this.bareDir, [
        'cat-file',
        '-t',
        `refs/heads/${this.branch}:${relPath}`,
      ]);
      if (typeRes.stdout.trim() !== 'blob') {
        return null;
      }
      const shaRes = await runBareGit(this.bareDir, [
        'rev-parse',
        `refs/heads/${this.branch}:${relPath}`,
      ]);
      const dataRes = await execFileAsync(
        'git',
        ['cat-file', 'blob', `refs/heads/${this.branch}:${relPath}`],
        {
          cwd: this.bareDir,
          encoding: 'buffer',
          windowsHide: true,
        }
      );
      return {
        sha: shaRes.stdout.trim(),
        contentBase64: dataRes.stdout.toString('base64'),
      };
    } catch {
      return null;
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.baseUrl);
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/user' && method === 'GET') {
      this.send(res, 200, { login: this.owner });
      return;
    }

    if (path === `/repos/${this.owner}/${this.repo}` && method === 'GET') {
      this.send(res, 200, {
        name: this.repo,
        full_name: `${this.owner}/${this.repo}`,
        private: true,
        default_branch: this.branch,
        owner: { login: this.owner },
        permissions: { pull: true, push: true, admin: true },
      });
      return;
    }

    if (
      path === `/repos/${this.owner}/${this.repo}/git/ref/heads/${this.branch}` &&
      method === 'GET'
    ) {
      const sha = await this.getHeadSha();
      this.send(res, 200, { object: { sha } });
      return;
    }

    const commitMatch = new RegExp(`^/repos/${this.owner}/${this.repo}/git/commits/([^/]+)$`).exec(
      path
    );
    if (commitMatch && method === 'GET') {
      const treeRes = await runBareGit(this.bareDir, ['rev-parse', `${commitMatch[1]}^{tree}`]);
      this.send(res, 200, {
        sha: commitMatch[1],
        tree: { sha: treeRes.stdout.trim() },
      });
      return;
    }

    const treeMatch = new RegExp(`^/repos/${this.owner}/${this.repo}/git/trees/([^/]+)$`).exec(
      path
    );
    if (treeMatch && method === 'GET') {
      const recursive = url.searchParams.get('recursive') === '1';
      const args = recursive ? ['ls-tree', '-r', treeMatch[1]!] : ['ls-tree', treeMatch[1]!];
      const out = await runBareGit(this.bareDir, args);
      const tree: Array<{ path: string; type: 'blob' | 'tree'; sha: string }> = [];
      for (const line of out.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const tabIdx = line.indexOf('\t');
        if (tabIdx < 0) continue;
        const meta = line.slice(0, tabIdx).trim().split(/\s+/);
        const type = meta[1] as 'blob' | 'tree';
        const sha = meta[2] ?? '';
        const itemPath = line.slice(tabIdx + 1);
        if ((type === 'blob' || type === 'tree') && sha) {
          tree.push({ path: itemPath, type, sha });
        }
      }
      this.send(res, 200, { sha: treeMatch[1], truncated: false, tree });
      return;
    }

    const contentsMatch = new RegExp(`^/repos/${this.owner}/${this.repo}/contents/(.+)$`).exec(
      path
    );
    if (contentsMatch) {
      const filePath = contentsMatch[1]!.split('/').map(decodeURIComponent).join('/');
      if (method === 'GET') {
        const blob = await this.getBlobInfoAtHead(filePath);
        if (blob) {
          this.send(res, 200, {
            type: 'file',
            sha: blob.sha,
            path: filePath,
            content: blob.contentBase64,
            encoding: 'base64',
          });
          return;
        }
        try {
          const lsRes = await runBareGit(this.bareDir, [
            'ls-tree',
            `refs/heads/${this.branch}:${filePath}`,
          ]);
          const entries = lsRes.stdout
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => {
              const tab = line.indexOf('\t');
              const meta = line.slice(0, tab).trim().split(/\s+/);
              const name = line.slice(tab + 1);
              return {
                type: meta[1] === 'tree' ? 'dir' : 'file',
                sha: meta[2],
                path: `${filePath}/${name}`,
              };
            });
          this.send(res, 200, entries);
        } catch {
          this.send(res, 404, { message: 'Not Found' });
        }
        return;
      }

      if (method === 'PUT') {
        const body = await this.readJson(req);
        const expectedSha = typeof body['sha'] === 'string' ? body['sha'] : undefined;
        const contentB64 = typeof body['content'] === 'string' ? body['content'] : '';
        const msg = typeof body['message'] === 'string' ? body['message'] : `update ${filePath}`;

        const result = await this.enqueueWrite(async () => {
          await runBareGit(this.mirrorWorkDir, ['fetch', 'origin', this.branch]);
          await runBareGit(this.mirrorWorkDir, ['reset', '--hard', `origin/${this.branch}`]);
          const current = await this.getBlobInfoAtHead(filePath);
          if (expectedSha && current?.sha !== expectedSha) {
            return { conflict: true as const };
          }
          const absTarget = join(this.mirrorWorkDir, filePath);
          await mkdir(dirname(absTarget), { recursive: true });
          await writeFile(absTarget, Buffer.from(contentB64, 'base64'));
          await runBareGit(this.mirrorWorkDir, ['add', '--', filePath]);
          await runBareGit(this.mirrorWorkDir, ['commit', '-m', msg]);
          await runBareGit(this.mirrorWorkDir, [
            'push',
            'origin',
            `HEAD:refs/heads/${this.branch}`,
          ]);
          const blob = await this.getBlobInfoAtHead(filePath);
          const commitSha = await this.getHeadSha();
          const treeSha = (
            await runBareGit(this.bareDir, ['rev-parse', `${commitSha}^{tree}`])
          ).stdout.trim();
          return {
            conflict: false as const,
            existed: Boolean(current),
            blobSha: blob!.sha,
            commitSha,
            treeSha,
          };
        });

        if (result.conflict) {
          this.send(res, 409, { message: 'SHA mismatch' });
          return;
        }

        this.send(res, result.existed ? 200 : 201, {
          content: { sha: result.blobSha },
          commit: { sha: result.commitSha, tree: { sha: result.treeSha } },
        });
        return;
      }

      if (method === 'DELETE') {
        const body = await this.readJson(req);
        const expectedSha = typeof body['sha'] === 'string' ? body['sha'] : undefined;
        const result = await this.enqueueWrite(async () => {
          await runBareGit(this.mirrorWorkDir, ['fetch', 'origin', this.branch]);
          await runBareGit(this.mirrorWorkDir, ['reset', '--hard', `origin/${this.branch}`]);
          const current = await this.getBlobInfoAtHead(filePath);
          if (!current) return { status: 404 as const };
          if (expectedSha && current.sha !== expectedSha) return { status: 409 as const };
          await runBareGit(this.mirrorWorkDir, ['rm', '-f', '--', filePath]);
          await runBareGit(this.mirrorWorkDir, ['commit', '-m', `delete ${filePath}`]);
          await runBareGit(this.mirrorWorkDir, [
            'push',
            'origin',
            `HEAD:refs/heads/${this.branch}`,
          ]);
          const commitSha = await this.getHeadSha();
          const treeSha = (
            await runBareGit(this.bareDir, ['rev-parse', `${commitSha}^{tree}`])
          ).stdout.trim();
          return { status: 200 as const, commitSha, treeSha };
        });

        if (result.status !== 200) {
          this.send(res, result.status, { message: 'Delete precondition failed' });
          return;
        }
        this.send(res, 200, {
          commit: { sha: result.commitSha, tree: { sha: result.treeSha } },
        });
        return;
      }
    }

    this.send(res, 404, { message: 'Not Found' });
  }
}

const deterministicProbeEnv: Partial<ProbeEnv> = {
  platform: 'linux',
  totalmemBytes: () => 4096 * 1024 * 1024,
  freememBytes: () => 2048 * 1024 * 1024,
  availableParallelism: () => 2,
  constrainedMemoryBytes: () => undefined,
  processMemoryUsage: () => ({
    rss: 96 * 1024 * 1024,
    heapTotal: 64 * 1024 * 1024,
    heapUsed: 42 * 1024 * 1024,
    external: 4 * 1024 * 1024,
    arrayBuffers: 2 * 1024 * 1024,
  }),
  heapSizeLimitBytes: () => 1024 * 1024 * 1024,
  readTextFile: () => Promise.resolve(null),
};

describe('Phase 4 Local-Git Mode Integration (US-018 & US-019)', () => {
  let rootTempDir = '';
  let gh!: BareGitBackedMockGitHub;
  const pat = 'github_pat_phase4_integration_secret_9876';

  beforeAll(async () => {
    rootTempDir = await mkdtemp(join(tmpdir(), 'gitdb-phase4-int-'));
    gh = new BareGitBackedMockGitHub(
      join(rootTempDir, 'remote-bare.git'),
      join(rootTempDir, 'api-mirror'),
      'alice',
      'gitdb-local-store',
      'main'
    );
    await gh.start();
  });

  afterAll(async () => {
    await gh.stop();
    await rm(rootTempDir, { recursive: true, force: true });
  });

  it('activates local-git via preflight + state machine, serves CRUD, syncs peer changes, detects divergence cleanly, flushes on shutdown, and deactivates back to github-api', async () => {
    const serverDataDir = join(rootTempDir, 'server-data');
    await mkdir(serverDataDir, { recursive: true });
    let bootstrapToken = '';

    const { app, runtime, metrics } = createGitDBApp({
      runtimeOptions: {
        dataDir: serverDataDir,
        encryptionKeyRaw: randomBytes(32).toString('hex'),
        apiBaseUrl: gh.baseUrl,
        allowInsecureLocalhostTest: true,
        localGitCloneUrlOverrideForTests: pathToFileURL(join(rootTempDir, 'remote-bare.git')).href,
        probeEnv: deterministicProbeEnv,
        onBootstrapTokenGenerated: (tok) => {
          bootstrapToken = tok;
        },
      },
    });
    await runtime.initializeFromEnvironment();

    // Admin bootstrap login & repository hydration
    const loginRes = await app.inject({
      method: 'POST',
      url: '/admin/login',
      payload: { bootstrapToken },
    });
    expect(loginRes.statusCode).toBe(200);
    let cookie = String(loginRes.headers['set-cookie']).split(';')[0]!;
    let csrfToken = loginRes.json<{ csrfToken: string }>().csrfToken;

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/admin/github/verify',
          headers: { cookie, 'x-csrf-token': csrfToken },
          payload: { pat },
        })
      ).statusCode
    ).toBe(200);

    const setupRes = await app.inject({
      method: 'POST',
      url: '/admin/setup',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        owner: 'alice',
        repo: 'gitdb-local-store',
        adminUsername: 'admin',
        adminPassword: 'Phase4StrongPassword!1',
      },
    });
    expect(setupRes.statusCode).toBe(200);
    if (setupRes.headers['set-cookie']) {
      cookie = String(setupRes.headers['set-cookie']).split(';')[0]!;
    }
    csrfToken = setupRes.json<{ csrfToken: string }>().csrfToken;

    // Issue read/write API key for /api/v1 document operations
    const keyRes = await app.inject({
      method: 'POST',
      url: '/admin/api-keys',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: {
        name: 'phase4-key',
        scopes: ['collections:read', 'documents:read', 'documents:write', 'documents:delete'],
      },
    });
    expect(keyRes.statusCode).toBe(201);
    const apiKey = keyRes.json<{ plaintextKey: string }>().plaintextKey;

    // 1. Run preflight -> all 7 checks pass
    const preflightRes = await app.inject({
      method: 'POST',
      url: '/admin/storage/local-git/preflight',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(preflightRes.statusCode).toBe(200);
    const preflightBody = preflightRes.json<{
      eligible: boolean;
      ephemeralWarning?: string;
      checks: Record<string, { ok: boolean }>;
    }>();
    expect(preflightBody.eligible).toBe(true);
    expect(Object.values(preflightBody.checks).every((c) => c.ok)).toBe(true);

    // 2. Activate local-git & poll job until succeeded
    const actRes = await app.inject({
      method: 'POST',
      url: '/admin/storage/local-git/activate',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(actRes.statusCode).toBe(202);
    const jobId = actRes.json<{ jobId: string }>().jobId;

    let finalJob: { status: string; state: string; error?: string } | undefined;
    for (let i = 0; i < 60; i++) {
      const pollRes = await app.inject({
        method: 'GET',
        url: `/admin/storage/jobs/${jobId}`,
        headers: { cookie },
      });
      finalJob = pollRes.json<{ status: string; state: string; error?: string }>();
      if (finalJob.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(finalJob?.status).toBe('succeeded');
    expect(finalJob?.state).toBe('local-git-ready');

    const statusAfterAct = (
      await app.inject({ method: 'GET', url: '/admin/storage/status', headers: { cookie } })
    ).json<{ activeMode: string; desiredMode: string; activeCloneDir: string | null }>();
    expect(statusAfterAct.activeMode).toBe('local-git');
    expect(statusAfterAct.desiredMode).toBe('local-git');
    const activeCloneDir = statusAfterAct.activeCloneDir!;
    expect(existsSync(join(activeCloneDir, '.gitdb', 'config.json'))).toBe(true);

    // 3. CRUD operations in local-git mode persist cleanly to bare remote
    const createDocRes = await app.inject({
      method: 'POST',
      url: '/api/v1/collections/orders/documents',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { item: 'keyboard', qty: 2 },
    });
    expect(createDocRes.statusCode).toBe(201);
    const createdDoc = createDocRes.json<{ document: { _id: string }; revision: string }>();
    const docId = createdDoc.document._id;

    // Verify commit pushed into bare repo and Prometheus metrics reflect local-git mode
    const remoteLs = await runBareGit(join(rootTempDir, 'remote-bare.git'), [
      'ls-tree',
      '-r',
      '--name-only',
      'refs/heads/main',
    ]);
    expect(remoteLs.stdout).toContain(`${docId}.json`);
    const metricsSnapshot = await metrics.buildJsonSnapshot(runtime);
    expect(metricsSnapshot['activeMode']).toBe('local-git');
    const metricsText = await metrics.toPrometheusText(runtime);
    expect(metricsText).toContain('pending_commits 0');
    expect(metricsText).toContain('sync_errors_total 0');
    expect(metricsText).toContain('final_sync_success 1');

    // 4. External peer commit -> /admin/sync/fetch fast-forwards & serves peer document
    const peerDir = join(rootTempDir, 'peer-clone');
    await runBareGit(undefined, [
      'clone',
      pathToFileURL(join(rootTempDir, 'remote-bare.git')).href,
      peerDir,
    ]);
    await runBareGit(peerDir, ['config', 'user.name', 'Peer Writer']);
    await runBareGit(peerDir, ['config', 'user.email', 'peer@gitdb.test']);

    // Read current doc via peer, modify it, commit & push to bare remote
    const readDocRes = await app.inject({
      method: 'GET',
      url: `/api/v1/collections/orders/documents/${docId}`,
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(readDocRes.statusCode).toBe(200);
    const docPath = readDocRes.json<{ path: string; document: Record<string, unknown> }>().path;
    await writeFile(
      join(peerDir, docPath),
      JSON.stringify({ _id: docId, item: 'keyboard-pro', qty: 5 }, null, 2) + '\n',
      'utf8'
    );
    await runBareGit(peerDir, ['add', docPath]);
    await runBareGit(peerDir, ['commit', '-m', 'peer update']);
    await runBareGit(peerDir, ['push', 'origin', 'main']);

    const fetchSyncRes = await app.inject({
      method: 'POST',
      url: '/admin/sync/fetch',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(fetchSyncRes.statusCode).toBe(200);
    expect(fetchSyncRes.json<{ syncState: string }>().syncState).toBe('idle');

    const afterPeerRead = await app.inject({
      method: 'GET',
      url: `/api/v1/collections/orders/documents/${docId}`,
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(
      afterPeerRead.json<{ document: { item: string; qty: number } }>().document
    ).toMatchObject({ item: 'keyboard-pro', qty: 5 });

    // 5. Deactivate back to github-api & clean workspace directory
    const deactRes = await app.inject({
      method: 'POST',
      url: '/admin/storage/local-git/deactivate',
      headers: { cookie, 'x-csrf-token': csrfToken },
      payload: { removeCloneWorkspace: true },
    });
    expect(deactRes.statusCode).toBe(202);
    const deactJobId = deactRes.json<{ jobId: string }>().jobId;

    let deactFinal: { status: string; state: string } | undefined;
    for (let i = 0; i < 60; i++) {
      const pollRes = await app.inject({
        method: 'GET',
        url: `/admin/storage/jobs/${deactJobId}`,
        headers: { cookie },
      });
      deactFinal = pollRes.json<{ status: string; state: string }>();
      if (deactFinal.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(deactFinal?.status).toBe('succeeded');
    expect(deactFinal?.state).toBe('api-ready');
    expect(existsSync(activeCloneDir)).toBe(false);

    // Verify reads still work in github-api mode
    const apiFallbackRead = await app.inject({
      method: 'GET',
      url: `/api/v1/collections/orders/documents/${docId}`,
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(apiFallbackRead.statusCode).toBe(200);
    expect(apiFallbackRead.json<{ document: { item: string } }>().document.item).toBe(
      'keyboard-pro'
    );

    // 6. Re-activate local-git, test divergence detection + clean ahead commit flush on shutdown
    const reactRes = await app.inject({
      method: 'POST',
      url: '/admin/storage/local-git/activate',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    const reactJobId = reactRes.json<{ jobId: string }>().jobId;
    for (let i = 0; i < 60; i++) {
      const s = (
        await app.inject({
          method: 'GET',
          url: `/admin/storage/jobs/${reactJobId}`,
          headers: { cookie },
        })
      ).json<{ status: string }>();
      if (s.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    // Create a local unpushed commit AND a different remote commit to verify divergence safety
    await runBareGit(activeCloneDir, ['commit', '--allow-empty', '-m', 'local-only-diverge']);
    await runBareGit(peerDir, ['pull', '--ff-only', 'origin', 'main']);
    await runBareGit(peerDir, ['commit', '--allow-empty', '-m', 'remote-only-diverge']);
    await runBareGit(peerDir, ['push', 'origin', 'main']);

    const conflictFetch = await app.inject({
      method: 'POST',
      url: '/admin/sync/fetch',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(conflictFetch.json<{ syncState: string }>().syncState).toBe('conflicted');

    // Attempting push during divergence must fail safely without --force overwriting remote
    const remoteHeadBeforeConflictPush = await gh.getHeadSha();
    const conflictPush = await app.inject({
      method: 'POST',
      url: '/admin/sync/push',
      headers: { cookie, 'x-csrf-token': csrfToken },
    });
    expect(conflictPush.json<{ syncState: string }>().syncState).toBe('conflicted');
    expect(await gh.getHeadSha()).toBe(remoteHeadBeforeConflictPush);

    // Resolve local clone to fast-forwardable ahead state so shutdown final-push pushes it cleanly
    await runBareGit(activeCloneDir, ['reset', '--hard', 'refs/remotes/origin/main']);
    await runBareGit(activeCloneDir, ['commit', '--allow-empty', '-m', 'final-shutdown-commit']);
    const expectedPushedHead = (
      await runBareGit(activeCloneDir, ['rev-parse', 'HEAD'])
    ).stdout.trim();

    const shutdown = new GracefulShutdownCoordinator({
      app,
      runtime,
      metrics,
      shutdownDeadlineMs: 10_000,
      onBeforeClose: async () => {
        await runtime.drainLocalGitForShutdown(8_000);
      },
    });
    const shutResult = await shutdown.shutdown('SIGTERM');
    expect(shutResult.clean).toBe(true);
    expect(await gh.getHeadSha()).toBe(expectedPushedHead);
  }, 45_000);
});
