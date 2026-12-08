import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BoundedMetadataIndex,
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  DocumentLRU,
  GitDBEngine,
  KeyedAsyncLockManager,
  MemoryPlanner,
  RepoCommitCoordinator,
  SchemaRegistry,
  ScopedDocumentCache,
  type BatchCommitResult,
  type CommitBatchOperation,
  type CommitResult,
  type DeleteResult,
  type ListPathsResult,
  type ProviderHealth,
  type RepositoryHead,
  type StorageProvider,
  type StoredDocument,
} from '@gitdb/core';
import { databaseDocumentPath, Schema } from '@gitdb/schema';

describe('Memory Envelope & Stability Benchmark (512 MB, 800 MB, 2042 MB)', () => {
  it('bounds Buffer LRU and compact binary metadata across 2,000+ docs and profile switches', async () => {
    const MB = 1024 * 1024;
    let availableHostMb = 3500;
    let selfRssMb = 110;
    let nowMs = 1_000_000;

    const planner = new MemoryPlanner({
      mode: 'constrained',
      expansionCooldownMs: 30_000,
      nowFn: () => nowMs,
      probeEnv: {
        platform: 'linux',
        totalmemBytes: () => 4096 * MB,
        freememBytes: () => availableHostMb * MB,
        availableParallelism: () => 4,
        constrainedMemoryBytes: () => undefined,
        processMemoryUsage: () => ({
          rss: selfRssMb * MB,
          heapTotal: 180 * MB,
          heapUsed: 120 * MB,
          external: 12 * MB,
          arrayBuffers: 6 * MB,
        }),
        heapSizeLimitBytes: () => 400 * MB,
        readTextFile: () =>
          Promise.resolve(`MemTotal: 4194304 kB\nMemAvailable: ${availableHostMb * 1024} kB\n`),
      },
    });

    const p512 = await planner.refreshPlan();
    expect(p512.effectiveCeilingMb).toBe(512);

    // Exercise 2,000 cached documents and binary SHA entries inside strict byte cap
    const cacheCapBytes = 256 * 1024;
    const lru = new DocumentLRU(cacheCapBytes);
    const meta = new BoundedMetadataIndex(256 * 1024);

    for (let i = 0; i < 2000; i++) {
      const id = i.toString(16).padStart(24, '0');
      const path = `collections/items/${id.slice(0, 2)}/${id}.json`;
      const sha = i.toString(16).padStart(40, 'a');
      lru.set(
        `scope:${path}`,
        { _id: id, seq: i, body: 'x'.repeat(256) },
        { id, path, revision: sha }
      );
      meta.setSha(path, sha);
    }

    expect(lru.getStats().currentBytes).toBeLessThanOrEqual(cacheCapBytes);
    expect(lru.getStats().evictions).toBeGreaterThan(0);
    expect(meta.getStats().bytes).toBeLessThanOrEqual(256 * 1024);

    // Switch to capped 800 MB and 2042 MB profiles cleanly (after hysteresis cooldown)
    planner.configure({ mode: 'capped', userCapMb: 800 });
    await planner.refreshPlan(); // starts cooldown window
    nowMs += 31_000;
    const p800 = await planner.refreshPlan();
    expect(p800.partitions.cacheMb).toBeGreaterThan(p512.partitions.cacheMb);

    planner.configure({ mode: 'capped', userCapMb: 2042 });
    await planner.refreshPlan();
    nowMs += 31_000;
    const p2042 = await planner.refreshPlan();
    expect(p2042.effectiveCeilingMb).toBeGreaterThan(800);
    expect(p2042.effectiveCeilingMb).toBeLessThanOrEqual(2042);

    // Neighbor contention drops host free RAM -> shrinks immediately below 2042 MB
    availableHostMb = 420;
    selfRssMb = 140;
    const clamped = await planner.refreshPlan({ documentLru: lru });
    expect(clamped.shrunkImmediately).toBe(true);
    expect(clamped.effectiveCeilingMb).toBeLessThan(800);
    expect(lru.getStats().maxBytes).toBe(clamped.partitions.cacheMb * MB);
  });

  it('streams bounded cursor find() queries over 2,500+ docs inside 512 MB Buffer LRU envelope', async () => {
    const files = new Map<string, { revision: string; text: string }>();
    const totalDocs = 2_500;
    const tenantSchema = new Schema({
      seq: { type: Number, required: true },
      bucket: { type: String, required: true },
      blob: { type: String, required: true },
    });

    for (let i = 0; i < totalDocs; i++) {
      const id = i.toString(16).padStart(24, '0');
      const p = databaseDocumentPath('default', 'events', id, 'sha256-prefix-1x2', {
        legacyRoot: true,
      });
      const doc = {
        _id: id,
        seq: i,
        bucket: 'stream',
        blob: 'y'.repeat(1024),
      };
      const text = JSON.stringify(doc);
      files.set(p, {
        revision: createHash('sha1').update(text).digest('hex'),
        text,
      });
    }

    const memProvider: StorageProvider = {
      getDocument(path: string): Promise<StoredDocument | null> {
        const rec = files.get(path);
        if (!rec) return Promise.resolve(null);
        const parsed = JSON.parse(rec.text) as Record<string, unknown>;
        return Promise.resolve({
          id: String(parsed['_id']),
          path,
          revision: rec.revision,
          value: parsed,
        });
      },
      putDocument(): Promise<CommitResult> {
        return Promise.reject(new Error('read-only benchmark'));
      },
      deleteDocument(): Promise<DeleteResult> {
        return Promise.reject(new Error('read-only benchmark'));
      },
      listPaths(prefix: string, cursor?: string, limit = 100): Promise<ListPathsResult> {
        const clean = prefix.endsWith('/') ? prefix : `${prefix}/`;
        const matching = [...files.keys()].filter((k) => k.startsWith(clean)).sort();
        const start = cursor ? Number(cursor) : 0;
        const slice = matching.slice(start, start + limit);
        const nextOffset = start + slice.length;
        return Promise.resolve({
          paths: slice,
          ...(nextOffset < matching.length ? { nextCursor: String(nextOffset) } : {}),
        });
      },
      applyBatch(_ops: readonly CommitBatchOperation[]): Promise<BatchCommitResult> {
        return Promise.reject(new Error('read-only benchmark'));
      },
      getRepositoryHead(): Promise<RepositoryHead> {
        return Promise.resolve({ commitSha: 'c0', treeSha: 't0' });
      },
      health(): Promise<ProviderHealth> {
        return Promise.resolve({ ok: true });
      },
    };

    const settings = createDefaultRepoSettings();
    const cacheCapBytes = 512 * 1024;
    const lru = new DocumentLRU(cacheCapBytes);
    const cache = new ScopedDocumentCache({
      lru,
      scopeKey: 'bench/events:main',
      freshnessPolicy: settings.cache.freshnessPolicy,
      ttlMs: 60_000,
    });
    settings.limits.maxScanDocs = 3_000;
    settings.limits.maxApiCallsPerQuery = 4_000;
    settings.limits.maxListLimit = 250;

    const schemas = new SchemaRegistry();
    schemas.set('events', tenantSchema);

    const engine = new GitDBEngine({
      provider: memProvider,
      repoConfig: createDefaultRepoConfig(),
      settings,
      schemas,
      locks: new KeyedAsyncLockManager(2_000),
      coordinator: new RepoCommitCoordinator(),
      cache,
    });

    // Stream 2,500 docs (2.5MB JSON) through bounded 250-item cursor pages inside 512KB Buffer LRU
    let cursor: string | undefined;
    let totalReturned = 0;
    for (let page = 0; page < 15; page++) {
      const res = await engine.findDocuments('events', {
        filter: { bucket: 'stream' },
        projection: ['seq', '-_id'],
        limit: 250,
        cursor,
      });
      totalReturned += res.items.length;
      expect(lru.getStats().currentBytes).toBeLessThanOrEqual(cacheCapBytes);
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }

    expect(totalReturned).toBe(totalDocs);
    expect(lru.getStats().evictions).toBeGreaterThan(0);
  });
});
