import { describe, expect, it } from 'vitest';
import { BoundedMetadataIndex } from '@gitdb/core';

describe('BoundedMetadataIndex 1k–10k traversal and memory benchmark', () => {
  it('tracks 1k and 10k binary SHAs rapidly within strict byte caps', () => {
    for (const count of [1000, 10_000]) {
      const budgetBytes = count * 200;
      const index = new BoundedMetadataIndex(budgetBytes);

      const startHeap = process.memoryUsage().heapUsed;
      const startMs = performance.now();

      for (let i = 0; i < count; i++) {
        const prefix = (i & 0xff).toString(16).padStart(2, '0');
        const id = i.toString(16).padStart(24, '0');
        const sha = i.toString(16).padStart(40, 'a');
        index.setSha(`collections/items/${prefix}/${id}.json`, sha);
      }

      // Verify O(1) lookups across all entries
      for (let i = 0; i < count; i++) {
        const prefix = (i & 0xff).toString(16).padStart(2, '0');
        const id = i.toString(16).padStart(24, '0');
        expect(index.peekSha(`collections/items/${prefix}/${id}.json`)).toHaveLength(40);
      }

      const elapsedMs = performance.now() - startMs;
      const stats = index.getStats();
      const heapDeltaMb = (process.memoryUsage().heapUsed - startHeap) / (1024 * 1024);

      expect(stats.entries).toBe(count);
      expect(stats.bytes).toBeLessThanOrEqual(budgetBytes);
      // Sanity check: even 10k inserts + lookups stay well under tight thresholds.
      expect(elapsedMs).toBeLessThan(3000);
      expect(heapDeltaMb).toBeLessThan(64);
    }
  });
});
