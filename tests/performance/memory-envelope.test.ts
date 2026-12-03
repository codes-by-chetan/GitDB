import { describe, expect, it } from 'vitest';
import { BoundedMetadataIndex, DocumentLRU, MemoryPlanner } from '@gitdb/core';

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
});
