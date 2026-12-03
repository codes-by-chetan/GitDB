import { describe, expect, it } from 'vitest';
import {
  OperationScheduler,
  RateLimitError,
  RateLimitTracker,
  ServiceUnavailableError,
} from '../src/index.js';

describe('RateLimitTracker and OperationScheduler', () => {
  it('prioritizes interactive writes/reads while preventing background starvation', async () => {
    const tracker = new RateLimitTracker();
    tracker.record({ limit: 5000, remaining: 4000, statusCode: 200, method: 'GET' });

    const scheduler = new OperationScheduler({
      tracker,
      maxConcurrent: 1,
      backgroundAgingThreshold: 2,
    });

    const order: string[] = [];
    let releaseFirst!: () => void;

    const blocker = scheduler.schedule(
      () =>
        new Promise<void>((resolve) => {
          order.push('first');
          releaseFirst = resolve;
        }),
      { priority: 'interactive-read' }
    );

    // Let pump start `blocker` before queuing remaining tasks.
    await Promise.resolve();

    const bg = scheduler.schedule(
      () => {
        order.push('bg');
        return Promise.resolve('bg');
      },
      { priority: 'background' }
    );
    const r1 = scheduler.schedule(
      () => {
        order.push('read1');
        return Promise.resolve('r1');
      },
      { priority: 'interactive-read' }
    );
    const w1 = scheduler.schedule(
      () => {
        order.push('write1');
        return Promise.resolve('w1');
      },
      { priority: 'interactive-write' }
    );
    const r2 = scheduler.schedule(
      () => {
        order.push('read2');
        return Promise.resolve('r2');
      },
      { priority: 'interactive-read' }
    );

    releaseFirst();
    await Promise.all([blocker, bg, r1, w1, r2]);

    // write1 runs first after blocker, then read1 (streak=2), then aged bg runs before read2!
    expect(order[0]).toBe('first');
    expect(order[1]).toBe('write1');
    expect(order.indexOf('bg')).toBeLessThan(order.indexOf('read2'));
  });

  it('retries safe reads with jittered backoff on 429 and rejects mutations/cooldown overflows cleanly', async () => {
    const now = 10_000;
    const tracker = new RateLimitTracker(() => now);
    const scheduler = new OperationScheduler({
      tracker,
      maxConcurrent: 2,
      baseBackoffMs: 10,
      randomFn: () => 0.5,
      nowFn: () => now,
    });

    let attempts = 0;
    const val = await scheduler.schedule(
      () => {
        attempts++;
        if (attempts === 1) {
          return Promise.reject(new ServiceUnavailableError('Transient 503', undefined));
        }
        return Promise.resolve('recovered');
      },
      { priority: 'interactive-read', retryableRead: true, maxRetries: 2, deadlineMs: 5000 }
    );
    expect(val).toBe('recovered');
    expect(attempts).toBe(2);

    // Simulate secondary rate limit cooldown exceeding deadline
    tracker.record({ statusCode: 429, retryAfterSeconds: 60, method: 'PUT' });
    await expect(
      scheduler.schedule(() => Promise.resolve('blocked'), {
        priority: 'interactive-write',
        deadlineMs: 2_000,
      })
    ).rejects.toBeInstanceOf(RateLimitError);

    expect(scheduler.getMetrics().quota.backgroundPaused).toBe(true);
    await expect(
      scheduler.schedule(() => Promise.resolve('bg-deferred'), { priority: 'background' })
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('rejects queue overflow with ServiceUnavailableError', async () => {
    const tracker = new RateLimitTracker();
    const scheduler = new OperationScheduler({
      tracker,
      maxConcurrent: 1,
      maxQueueDepth: 1,
    });

    let release!: () => void;
    const p1 = scheduler.schedule(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    await Promise.resolve();

    const p2 = scheduler.schedule(() => Promise.resolve('queued'));
    await expect(scheduler.schedule(() => Promise.resolve('overflow'))).rejects.toBeInstanceOf(
      ServiceUnavailableError
    );

    release();
    await Promise.all([p1, p2]);
  });
});
