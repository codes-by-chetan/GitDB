import { ServiceUnavailableError } from '../errors/domain-error.js';

interface Waiter {
  resolve: () => void;
  reject: (err: Error) => void;
  settled: boolean;
}

export interface LockAcquireOptions {
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
}

export function docLockKey(database: string, collection: string, id: string): string {
  return `doc:${database}:${collection}:${id}`;
}

export function uniqueLockKey(
  database: string,
  collection: string,
  indexName: string,
  keyHash: string
): string {
  return `uniq:${database}:${collection}:${indexName}:${keyHash}`;
}

export function secondaryLockKey(
  database: string,
  collection: string,
  indexName: string,
  keyHash: string
): string {
  return `sec:${database}:${collection}:${indexName}:${keyHash}`;
}

export function schemaLockKey(database: string, collection: string): string {
  return `schema:${database}:${collection}`;
}

export function relationLockKey(
  database: string,
  targetCollection: string,
  parentId: string
): string {
  return `rel:${database}:${targetCollection}:${parentId}`;
}

/**
 * FIFO per-key async mutex manager preventing concurrent mutations to the same document.
 */
export class KeyedAsyncLockManager {
  private readonly queues = new Map<string, Waiter[]>();
  private readonly defaultTimeoutMs: number;
  private timeoutsTotal = 0;
  private activeMultiKeyOps = 0;
  private multiKeyAcquisitionsTotal = 0;

  constructor(defaultTimeoutMs = 10_000) {
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  public async withLock<T>(
    key: string,
    fn: () => Promise<T>,
    options: LockAcquireOptions = {}
  ): Promise<T> {
    await this.acquire(key, options);
    try {
      return await fn();
    } finally {
      this.release(key);
    }
  }

  /**
   * Acquires all unique keys in strict lexicographical order under a shared timeout
   * budget to prevent circular-wait deadlocks and guarantee clean reverse rollback.
   */
  public async withLocks<T>(
    keys: readonly string[],
    fn: () => Promise<T>,
    options: LockAcquireOptions = {}
  ): Promise<T> {
    const ordered = Array.from(new Set(keys.filter((k) => k.length > 0))).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    if (ordered.length === 0) {
      return fn();
    }
    if (ordered.length === 1) {
      return this.withLock(ordered[0]!, fn, options);
    }

    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const deadlineMs = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
    const acquired: string[] = [];

    this.activeMultiKeyOps += 1;
    this.multiKeyAcquisitionsTotal += 1;

    try {
      for (const key of ordered) {
        let remainingTimeout = timeoutMs;
        if (deadlineMs > 0) {
          remainingTimeout = deadlineMs - Date.now();
          if (remainingTimeout <= 0) {
            this.timeoutsTotal += 1;
            throw new ServiceUnavailableError(
              `Timed out waiting for multi-key lock after ${timeoutMs}ms.`,
              1
            );
          }
        }

        await this.acquire(key, {
          signal: options.signal,
          timeoutMs: remainingTimeout,
        });
        acquired.push(key);
      }

      return await fn();
    } finally {
      for (let i = acquired.length - 1; i >= 0; i--) {
        this.release(acquired[i]!);
      }
      this.activeMultiKeyOps -= 1;
    }
  }

  private acquire(key: string, options: LockAcquireOptions): Promise<void> {
    if (options.signal?.aborted) {
      return Promise.reject(
        new ServiceUnavailableError('Operation aborted before lock acquisition.')
      );
    }

    let queue = this.queues.get(key);
    if (!queue) {
      queue = [];
      this.queues.set(key, queue);
      // Fast path: push active holder sentinel so future callers queue behind it.
      queue.push({ resolve: () => undefined, reject: () => undefined, settled: true });
      return Promise.resolve();
    }

    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, settled: false };
      queue.push(waiter);

      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        options.signal?.removeEventListener('abort', onAbort);
      };

      const failWaiter = (err: Error): void => {
        if (waiter.settled) return;
        waiter.settled = true;
        cleanup();
        const idx = queue.indexOf(waiter);
        if (idx > 0) {
          queue.splice(idx, 1);
        }
        reject(err);
      };

      const onAbort = (): void => {
        failWaiter(new ServiceUnavailableError('Lock wait aborted by caller.'));
      };

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.timeoutsTotal++;
          failWaiter(
            new ServiceUnavailableError(
              `Timed out waiting for document lock after ${timeoutMs}ms.`,
              1
            )
          );
        }, timeoutMs);
      }

      options.signal?.addEventListener('abort', onAbort, { once: true });

      // Wrap resolve so timer/signal listeners always clean up once granted.
      waiter.resolve = (): void => {
        if (waiter.settled) return;
        waiter.settled = true;
        cleanup();
        resolve();
      };
    });
  }

  private release(key: string): void {
    const queue = this.queues.get(key);
    if (!queue) return;

    // Remove current holder at index 0.
    queue.shift();

    while (queue.length > 0) {
      const next = queue[0]!;
      if (next.settled) {
        queue.shift();
        continue;
      }
      // Next becomes active holder at index 0; grant lock.
      next.resolve();
      return;
    }

    this.queues.delete(key);
  }

  public get activeLockCount(): number {
    return this.queues.size;
  }

  public getStats(): {
    activeLocks: number;
    waitingWaiters: number;
    timeoutsTotal: number;
    activeMultiKeyOps: number;
    multiKeyAcquisitionsTotal: number;
  } {
    let waitingWaiters = 0;
    for (const q of this.queues.values()) {
      waitingWaiters += Math.max(0, q.length - 1);
    }
    return {
      activeLocks: this.queues.size,
      waitingWaiters,
      timeoutsTotal: this.timeoutsTotal,
      activeMultiKeyOps: this.activeMultiKeyOps,
      multiKeyAcquisitionsTotal: this.multiKeyAcquisitionsTotal,
    };
  }
}
