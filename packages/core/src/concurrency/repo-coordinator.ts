import { ServiceUnavailableError } from '../errors/domain-error.js';

interface QueuedCommitTask {
  run: () => Promise<void>;
}

export interface RepoCoordinatorOptions {
  maxQueueDepth?: number | undefined;
}

export interface RepoCoordinatorStats {
  inFlight: boolean;
  queueLength: number;
  draining: boolean;
  completedTotal: number;
  failedTotal: number;
}

/**
 * Serializes all branch-mutating repository operations (both document writes and `.gitdb/*`
 * control-plane commits) to preserve branch HEAD integrity and prevent unbounded write queues.
 */
export class RepoCommitCoordinator {
  private readonly queue: QueuedCommitTask[] = [];
  private maxQueueDepth: number;
  private inFlight = false;
  private draining = false;
  private completedTotal = 0;
  private failedTotal = 0;
  private drainResolvers: Array<() => void> = [];

  constructor(options: RepoCoordinatorOptions = {}) {
    this.maxQueueDepth = Math.max(1, options.maxQueueDepth ?? 64);
  }

  public setMaxQueueDepth(maxDepth: number): void {
    this.maxQueueDepth = Math.max(1, Math.floor(maxDepth));
  }

  public runExclusive<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.draining) {
      return Promise.reject(
        new ServiceUnavailableError('Server is draining; new writes are temporarily rejected.', 5)
      );
    }

    if (signal?.aborted) {
      return Promise.reject(
        new ServiceUnavailableError('Write operation aborted before entering commit queue.')
      );
    }

    if (this.queue.length >= this.maxQueueDepth) {
      return Promise.reject(
        new ServiceUnavailableError('Repository commit queue is full; please retry shortly.', 2)
      );
    }

    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        run: async () => {
          if (signal?.aborted) {
            reject(new ServiceUnavailableError('Write operation aborted while queued.'));
            return;
          }
          try {
            const result = await fn();
            this.completedTotal++;
            resolve(result);
          } catch (err) {
            this.failedTotal++;
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        },
      });
      this.pump();
    });
  }

  private pump(): void {
    if (this.inFlight) {
      return;
    }

    const next = this.queue.shift();
    if (!next) {
      if (this.draining) {
        const resolvers = this.drainResolvers;
        this.drainResolvers = [];
        for (const r of resolvers) r();
      }
      return;
    }

    this.inFlight = true;
    void next.run().finally(() => {
      this.inFlight = false;
      this.pump();
    });
  }

  /**
   * Stops accepting new mutations and waits up to `deadlineMs` for accepted commits to finish.
   * Returns `true` if all queued/in-flight commits completed before the deadline.
   */
  public async beginDrain(deadlineMs = 30_000): Promise<boolean> {
    this.draining = true;
    if (!this.inFlight && this.queue.length === 0) {
      return true;
    }

    return new Promise<boolean>((resolve) => {
      const onDrained = (): void => {
        clearTimeout(timer);
        resolve(true);
      };

      const timer = setTimeout(() => {
        const idx = this.drainResolvers.indexOf(onDrained);
        if (idx >= 0) this.drainResolvers.splice(idx, 1);
        resolve(false);
      }, deadlineMs);

      this.drainResolvers.push(onDrained);
    });
  }

  public getStats(): RepoCoordinatorStats {
    return {
      inFlight: this.inFlight,
      queueLength: this.queue.length,
      draining: this.draining,
      completedTotal: this.completedTotal,
      failedTotal: this.failedTotal,
    };
  }
}
