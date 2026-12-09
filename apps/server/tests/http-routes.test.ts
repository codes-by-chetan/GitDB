import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGitDBApp } from '../src/app.js';

describe('Fastify HTTP Transport Guards & Rate Limiter', () => {
  it('enforces sliding-window rate limits with 429 and Retry-After', async () => {
    const { app, rateLimiter } = createGitDBApp({
      apiRateLimitPerMinute: 2,
    });
    rateLimiter.consume('127.0.0.1');
    rateLimiter.consume('127.0.0.1');

    const limitedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/collections',
    });
    expect(limitedRes.statusCode).toBe(429);
    expect(Number(limitedRes.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(limitedRes.json<{ error: { code: string } }>().error.code).toBe('RATE_LIMITED');
    await app.close();
  });

  it('rejects oversized bodies with 413 and prototype-pollution JSON safely with 422', async () => {
    const { app, runtime } = createGitDBApp({
      bodyLimitBytes: 256,
    });

    // Force ready state with a minimal stub engine so preValidation runs payload checks cleanly.
    const {
      KeyedAsyncLockManager,
      RepoCommitCoordinator,
      SchemaRegistry,
      createDefaultRepoConfig,
      createDefaultRepoSettings,
      GitDBEngine,
    } = await import('@gitdb/core');

    const stubProvider = {
      getDocument: () => Promise.resolve(null),
      putDocument: () => Promise.resolve({ revision: 'r1' }),
      deleteDocument: () => Promise.resolve({}),
      listPaths: () => Promise.resolve({ paths: [] }),
      getRepositoryHead: () => Promise.resolve({ commitSha: 'c1', treeSha: 't1' }),
      health: () => Promise.resolve({ ok: true }),
    };

    const engine = new GitDBEngine({
      provider: stubProvider,
      repoConfig: createDefaultRepoConfig(),
      settings: createDefaultRepoSettings(),
      schemas: new SchemaRegistry(),
      locks: new KeyedAsyncLockManager(),
      coordinator: new RepoCommitCoordinator(),
    });

    (runtime as unknown as { lifecycleState: string; engine: unknown }).lifecycleState = 'ready';
    (runtime as unknown as { lifecycleState: string; engine: unknown }).engine = engine;

    const oversized = await app.inject({
      method: 'POST',
      url: '/api/v1/collections/users/documents',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ data: 'x'.repeat(512) }),
    });
    expect(oversized.statusCode).toBe(413);

    const protoPollute = await app.inject({
      method: 'POST',
      url: '/api/v1/collections/users/documents',
      headers: { 'content-type': 'application/json' },
      payload: '{"__proto__":{"polluted":true},"name":"test"}',
    });
    expect(protoPollute.statusCode).toBe(422);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

    // Mark draining -> health/ready returns 503
    runtime.markDraining();
    const drainingReady = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(drainingReady.statusCode).toBe(503);
    expect(drainingReady.json<{ lifecycleState: string }>().lifecycleState).toBe('draining');

    await app.close();
  });

  it('sheds non-essential GET /api/v1 reads with 503 MEMORY_PRESSURE when critical', async () => {
    const MB = 1024 * 1024;
    const { app, runtime } = createGitDBApp({
      runtimeOptions: {
        memoryMode: 'constrained',
        probeEnv: {
          platform: 'linux',
          totalmemBytes: () => 2048 * MB,
          freememBytes: () => 1024 * MB,
          availableParallelism: () => 4,
          constrainedMemoryBytes: () => undefined,
          processMemoryUsage: () => ({
            rss: 495 * MB,
            heapTotal: 420 * MB,
            heapUsed: 380 * MB,
            external: 10 * MB,
            arrayBuffers: 4 * MB,
          }),
          heapSizeLimitBytes: () => 400 * MB,
          readTextFile: () => Promise.resolve('MemAvailable: 1048576 kB\n'),
        },
      },
    });

    const {
      KeyedAsyncLockManager,
      RepoCommitCoordinator,
      SchemaRegistry,
      createDefaultRepoConfig,
      createDefaultRepoSettings,
      GitDBEngine,
    } = await import('@gitdb/core');

    const engine = new GitDBEngine({
      provider: {
        getDocument: () => Promise.resolve(null),
        putDocument: () => Promise.resolve({ revision: 'r1' }),
        deleteDocument: () => Promise.resolve({}),
        listPaths: () => Promise.resolve({ paths: [] }),
        getRepositoryHead: () => Promise.resolve({ commitSha: 'c1', treeSha: 't1' }),
        health: () => Promise.resolve({ ok: true }),
      },
      repoConfig: createDefaultRepoConfig(),
      settings: createDefaultRepoSettings(),
      schemas: new SchemaRegistry(),
      locks: new KeyedAsyncLockManager(),
      coordinator: new RepoCommitCoordinator(),
    });
    (runtime as unknown as { lifecycleState: string; engine: unknown }).lifecycleState = 'ready';
    (runtime as unknown as { lifecycleState: string; engine: unknown }).engine = engine;

    await runtime.memoryWatchdog.evaluateNow();
    expect(runtime.memoryWatchdog.getLevel()).toBe('critical');

    const shedRes = await app.inject({ method: 'GET', url: '/api/v1/collections' });
    expect(shedRes.statusCode).toBe(503);
    expect(shedRes.json<{ error: { code: string } }>().error.code).toBe('MEMORY_PRESSURE');
    expect(Number(shedRes.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Health live remains 200 even during memory pressure
    expect((await app.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
    await app.close();
  });

  it('serves Admin SPA fallback without colliding with /admin/* or /api/v1/* 404s', async () => {
    const tempDist = mkdtempSync(join(tmpdir(), 'gitdb-admin-dist-'));
    try {
      writeFileSync(
        join(tempDist, 'index.html'),
        '<!doctype html><html><body>GitDB SPA</body></html>'
      );
      const { app } = createGitDBApp({ adminDistDir: tempDist });

      const spaRoute = await app.inject({ method: 'GET', url: '/collections' });
      expect(spaRoute.statusCode).toBe(200);
      expect(spaRoute.body).toContain('GitDB SPA');

      const missingAdminApi = await app.inject({ method: 'GET', url: '/admin/does-not-exist' });
      expect(missingAdminApi.statusCode).toBe(404);
      expect(missingAdminApi.json<{ error: { code: string } }>().error.code).toBe('NOT_FOUND');

      // Missing hashed asset returns 404 JSON rather than index.html (prevents MIME mismatch)
      const missingAsset = await app.inject({
        method: 'GET',
        url: '/assets/nonexistent-hash.js',
      });
      expect(missingAsset.statusCode).toBe(404);

      // Rebuilt Vite assets written after app boot still serve cleanly with JS MIME type
      mkdirSync(join(tempDist, 'assets'), { recursive: true });
      writeFileSync(join(tempDist, 'assets', 'index-new-hash.js'), 'console.log("ok");\n');
      const rebuiltAsset = await app.inject({
        method: 'GET',
        url: '/assets/index-new-hash.js',
      });
      expect(rebuiltAsset.statusCode).toBe(200);
      expect(String(rebuiltAsset.headers['content-type'])).toContain('javascript');
      expect(rebuiltAsset.body).toContain('console.log("ok")');

      await app.close();
    } finally {
      rmSync(tempDist, { recursive: true, force: true });
    }
  });
});
