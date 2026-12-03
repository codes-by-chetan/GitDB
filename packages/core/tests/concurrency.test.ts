import { describe, expect, it } from 'vitest';
import {
  KeyedAsyncLockManager,
  RepoCommitCoordinator,
  ServiceUnavailableError,
} from '../src/index.js';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('KeyedAsyncLockManager and RepoCommitCoordinator', () => {
  it('serializes same-key operations while allowing distinct keys concurrently and cleans up queues', async () => {
    const locks = new KeyedAsyncLockManager(500);
    const trace: string[] = [];

    await Promise.all([
      locks.withLock('users:1', async () => {
        trace.push('1a-start');
        await delay(20);
        trace.push('1a-end');
      }),
      locks.withLock('users:1', async () => {
        trace.push('1b-start');
        await delay(5);
        trace.push('1b-end');
      }),
      locks.withLock('users:2', async () => {
        trace.push('2-run');
        await delay(5);
      }),
    ]);

    expect(trace.indexOf('1a-end')).toBeLessThan(trace.indexOf('1b-start'));
    expect(locks.activeLockCount).toBe(0);
  });

  it('releases lock on errors and enforces lock timeouts', async () => {
    const locks = new KeyedAsyncLockManager(30);

    await expect(
      locks.withLock('users:err', async () => {
        await delay(5);
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(locks.activeLockCount).toBe(0);

    let releaseFirst!: () => void;
    const firstDone = locks.withLock(
      'users:slow',
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve;
        }),
      { timeoutMs: 1000 }
    );

    await expect(
      locks.withLock('users:slow', () => Promise.resolve('never'))
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    releaseFirst();
    await firstDone;
    expect(locks.activeLockCount).toBe(0);
  });

  it('serializes all branch commits, bounds queue depth, and drains cleanly', async () => {
    const coordinator = new RepoCommitCoordinator({ maxQueueDepth: 2 });
    const order: string[] = [];

    let releaseFirst!: () => void;
    const p1 = coordinator.runExclusive(
      () =>
        new Promise<string>((resolve) => {
          order.push('c1-start');
          releaseFirst = () => {
            order.push('c1-end');
            resolve('ok1');
          };
        })
    );

    const p2 = coordinator.runExclusive(() => {
      order.push('c2');
      return Promise.resolve('ok2');
    });
    const p3 = coordinator.runExclusive(() => {
      order.push('c3');
      return Promise.resolve('ok3');
    });

    // Queue already has 2 waiting items (p2, p3); 4th submission must reject with 503.
    await expect(
      coordinator.runExclusive(() => Promise.resolve('overflow'))
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    const drainPromise = coordinator.beginDrain(1000);
    await expect(
      coordinator.runExclusive(() => Promise.resolve('draining'))
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    releaseFirst();
    expect(await Promise.all([p1, p2, p3])).toEqual(['ok1', 'ok2', 'ok3']);
    expect(await drainPromise).toBe(true);
    expect(order).toEqual(['c1-start', 'c1-end', 'c2', 'c3']);
  });
});
