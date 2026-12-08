import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConflictError,
  docLockKey,
  IdempotencyManager,
  KeyedAsyncLockManager,
  RepoCommitCoordinator,
  schemaLockKey,
  ServiceUnavailableError,
  uniqueLockKey,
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

  it('acquires multi-key locks in global sorted order without deadlocking and rolls back partial locks on timeout', async () => {
    const locks = new KeyedAsyncLockManager(40);
    const keyA = docLockKey('db', 'users', 'a');
    const keyB = uniqueLockKey('db', 'users', 'email', 'hash1');
    const keyC = schemaLockKey('db', 'users');
    expect(keyA.startsWith('doc:')).toBe(true);
    expect(keyB.startsWith('uniq:')).toBe(true);
    expect(keyC.startsWith('schema:')).toBe(true);

    // Run opposite caller key orderings concurrently; deterministic sorting prevents circular-wait deadlocks.
    const completed: string[] = [];
    await Promise.all([
      locks.withLocks(
        [keyB, keyA],
        async () => {
          await delay(15);
          completed.push('caller-1');
        },
        { timeoutMs: 500 }
      ),
      locks.withLocks(
        [keyA, keyB, keyA],
        async () => {
          await delay(10);
          completed.push('caller-2');
        },
        { timeoutMs: 500 }
      ),
    ]);
    expect(completed).toHaveLength(2);
    expect(locks.activeLockCount).toBe(0);
    expect(locks.getStats().multiKeyAcquisitionsTotal).toBe(2);

    // Hold lock "zzz" (acquired second after "aaa") so caller timing out on "zzz" MUST release "aaa".
    let releaseSecond!: () => void;
    const holdZzz = locks.withLock(
      'zzz',
      () =>
        new Promise<void>((resolve) => {
          releaseSecond = resolve;
        }),
      { timeoutMs: 1_000 }
    );

    await expect(
      locks.withLocks(['zzz', 'aaa'], () => Promise.resolve('never'), { timeoutMs: 35 })
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    // "aaa" must be immediately free even while "zzz" is still held!
    await locks.withLock('aaa', () => Promise.resolve('ok'), { timeoutMs: 30 });

    releaseSecond();
    await holdZzz;
    expect(locks.activeLockCount).toBe(0);
  });

  it('persists idempotency records across restarts, reconciles uncertain writes, and rejects payload mismatches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gitdb-idem-'));
    try {
      const snapshotPath = join(dir, 'idempotency.json');
      const store = new Map<string, { _id: string; email: string }>();

      const mgr1 = new IdempotencyManager({ persistFilePath: snapshotPath, ttlMs: 60_000 });
      // Simulate commit persisting remotely before response fails/times out on first process.
      await expect(
        mgr1.runCreate({
          idempotencyKey: 'signup-req-1',
          database: 'app',
          collection: 'users',
          payload: { name: 'Ada', email: 'ada@example.com' },
          allocateId: () => '507f1f77bcf86cd799439011',
          createWithId: (docId) => {
            store.set(docId, { _id: docId, email: 'ada@example.com' });
            return Promise.reject(
              new ServiceUnavailableError('Simulated HTTP timeout after commit')
            );
          },
          reconcileById: () => Promise.resolve(null),
        })
      ).rejects.toBeInstanceOf(ServiceUnavailableError);

      // Restart with a fresh IdempotencyManager loading the persisted journal.
      const mgr2 = new IdempotencyManager({ persistFilePath: snapshotPath, ttlMs: 60_000 });
      let createCalledOnRetry = false;
      const retried = await mgr2.runCreate({
        idempotencyKey: 'signup-req-1',
        database: 'app',
        collection: 'users',
        payload: { email: 'ada@example.com', name: 'Ada' }, // different key order, same canonical payload
        allocateId: () => '507f1f77bcf86cd799439099',
        createWithId: (docId) => {
          createCalledOnRetry = true;
          return Promise.resolve({
            document: { _id: docId },
            revision: 'rev-new',
            path: 'databases/app/collections/users/00/new.json',
          });
        },
        reconcileById: (docId) => {
          const found = store.get(docId);
          return Promise.resolve(
            found
              ? {
                  document: found,
                  revision: 'rev-reconciled',
                  path: `databases/app/collections/users/aa/${docId}.json`,
                  commitSha: 'c_reconciled',
                }
              : null
          );
        },
      });

      expect(createCalledOnRetry).toBe(false);
      expect(retried.document['_id']).toBe('507f1f77bcf86cd799439011');
      expect(store.size).toBe(1);

      // Mismatching body with same Idempotency-Key must be rejected.
      await expect(
        mgr2.runCreate({
          idempotencyKey: 'signup-req-1',
          database: 'app',
          collection: 'users',
          payload: { email: 'other@example.com', name: 'Ada' },
          allocateId: () => 'unused',
          createWithId: () => Promise.reject(new Error('should not run')),
          reconcileById: () => Promise.resolve(null),
        })
      ).rejects.toBeInstanceOf(ConflictError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
