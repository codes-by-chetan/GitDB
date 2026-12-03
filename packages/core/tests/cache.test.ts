import { describe, expect, it } from 'vitest';
import { DocumentLRU, InFlightDeduplicator, ScopedDocumentCache } from '../src/index.js';

describe('Buffer-backed DocumentLRU, ScopedDocumentCache, and InFlightDeduplicator', () => {
  it('accounts exact Buffer byte sizes, evicts LRU tail, and supports dynamic resize/trim', () => {
    const lru = new DocumentLRU(1024, 0.8);
    expect(lru.set('k1', { text: 'a'.repeat(200) }, { id: '1', path: 'p1', revision: 'r1' })).toBe(
      true
    );
    expect(lru.set('k2', { text: 'b'.repeat(200) }, { id: '2', path: 'p2', revision: 'r2' })).toBe(
      true
    );
    // Touch k1 so k2 becomes LRU
    expect(lru.get('k1')?.value['text']).toBe('a'.repeat(200));

    // Adding k3 forces eviction of k2 first
    expect(lru.set('k3', { text: 'c'.repeat(250) }, { id: '3', path: 'p3', revision: 'r3' })).toBe(
      true
    );
    expect(lru.peekMeta('k2')).toBeUndefined();
    expect(lru.peekMeta('k1')).toBeDefined();

    // Dynamic pressure resize & trim
    lru.trimToRatio(0.5);
    expect(lru.getStats().pressureEvictions).toBeGreaterThanOrEqual(1);

    // Rejects oversized entry > maxEntryRatio
    const smallBudgetLru = new DocumentLRU(1000, 0.1);
    expect(
      smallBudgetLru.set('big', { data: 'x'.repeat(300) }, { id: '9', path: 'p9', revision: 'r9' })
    ).toBe(false);
  });

  it('isolates cache keys by repo/branch scope and honors TTL freshness & invalidation', () => {
    let now = 10_000;
    const lru = new DocumentLRU(1024 * 1024);
    const mainCache = new ScopedDocumentCache({
      lru,
      scopeKey: 'alice/db:main',
      freshnessPolicy: 'bounded-ttl',
      ttlMs: 5_000,
      nowFn: () => now,
    });
    const devCache = new ScopedDocumentCache({
      lru,
      scopeKey: 'alice/db:dev',
      freshnessPolicy: 'bounded-ttl',
      ttlMs: 5_000,
      nowFn: () => now,
    });

    mainCache.set({
      id: '1',
      path: 'collections/users/aa/1.json',
      revision: 'r_main',
      value: { v: 1 },
    });
    devCache.set({
      id: '1',
      path: 'collections/users/aa/1.json',
      revision: 'r_dev',
      value: { v: 2 },
    });

    expect(mainCache.get('collections/users/aa/1.json')?.value['v']).toBe(1);
    expect(devCache.get('collections/users/aa/1.json')?.value['v']).toBe(2);

    now += 6_000;
    expect(mainCache.get('collections/users/aa/1.json')).toBeUndefined();

    devCache.invalidate('collections/users/aa/1.json');
    expect(devCache.peekRevision('collections/users/aa/1.json')).toBeUndefined();
  });

  it('deduplicates concurrent cache misses and aborts upstream only when all callers abort', async () => {
    const dedup = new InFlightDeduplicator();
    let fetchCalls = 0;
    let upstreamAborted = false;

    const c1 = new AbortController();
    const c2 = new AbortController();

    const p1 = dedup.run(
      'doc:1',
      (signal) =>
        new Promise<string>((resolve, reject) => {
          fetchCalls++;
          signal.addEventListener('abort', () => {
            upstreamAborted = true;
            reject(new Error('aborted'));
          });
          setTimeout(() => resolve('doc-payload'), 30);
        }),
      c1.signal
    );

    const p2 = dedup.run('doc:1', () => Promise.resolve('should-not-run'), c2.signal);

    c1.abort();
    await expect(p1).rejects.toThrow();
    expect(upstreamAborted).toBe(false);
    expect(await p2).toBe('doc-payload');
    expect(fetchCalls).toBe(1);
    expect(dedup.activeCount).toBe(0);

    // Track mutation epoch for stale-read guards
    const before = dedup.getEpoch('doc:1');
    dedup.markMutation('doc:1');
    expect(dedup.getEpoch('doc:1')).toBeGreaterThan(before);
  });
});
