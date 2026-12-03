import { RateLimitError, ServiceUnavailableError } from '../errors/domain-error.js';
import type { RateHeaderSample, RateLimitTracker, RateQuotaSnapshot } from './rate-tracker.js';

export type SchedulerPriority = 'interactive-write' | 'interactive-read' | 'background';

export interface ScheduleOptions {
  priority?: SchedulerPriority | undefined;
  retryableRead?: boolean | undefined;
  deadlineMs?: number | undefined;
  maxRetries?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface OperationSchedulerOptions {
  tracker: RateLimitTracker;
  maxConcurrent?: number | undefined;
  maxQueueDepth?: number | undefined;
  writePacingMs?: number | undefined;
  backgroundAgingThreshold?: number | undefined;
  baseBackoffMs?: number | undefined;
  randomFn?: (() => number) | undefined;
  nowFn?: (() => number) | undefined;
}

export interface SchedulerMetricsSnapshot {
  requestsTotal: number;
  retriesTotal: number;
  failuresTotal: number;
  activeCount: number;
  queueDepthByPriority: Record<SchedulerPriority, number>;
  quota: RateQuotaSnapshot;
}

interface QueuedOp {
  priority: SchedulerPriority;
  retryableRead: boolean;
  deadlineAt: number;
  maxRetries: number;
  signal?: AbortSignal | undefined;
  run: () => void;
  fail: (err: Error) => void;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ServiceUnavailableError('Operation aborted while waiting in scheduler.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Centralized GitHub API scheduler enforcing bounded concurrency, priority lanes with
 * anti-starvation aging, rate cooldowns, deadline failures, and jittered safe-read retries.
 */
export class OperationScheduler {
  private readonly tracker: RateLimitTracker;
  private maxConcurrent: number;
  private maxQueueDepth: number;
  private writePacingMs: number;
  private readonly backgroundAgingThreshold: number;
  private readonly baseBackoffMs: number;
  private readonly randomFn: () => number;
  private readonly nowFn: () => number;

  private readonly queues: Record<SchedulerPriority, QueuedOp[]> = {
    'interactive-write': [],
    'interactive-read': [],
    background: [],
  };

  private activeCount = 0;
  private interactiveStreak = 0;
  private lastWriteStartedAt = 0;
  private pumpScheduled = false;
  private requestsTotal = 0;
  private retriesTotal = 0;
  private failuresTotal = 0;

  constructor(options: OperationSchedulerOptions) {
    this.tracker = options.tracker;
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 4);
    this.maxQueueDepth = Math.max(1, options.maxQueueDepth ?? 128);
    this.writePacingMs = Math.max(0, options.writePacingMs ?? 0);
    this.backgroundAgingThreshold = Math.max(1, options.backgroundAgingThreshold ?? 8);
    this.baseBackoffMs = Math.max(10, options.baseBackoffMs ?? 250);
    this.randomFn = options.randomFn ?? Math.random;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public updateLimits(limits: {
    maxConcurrent?: number | undefined;
    maxQueueDepth?: number | undefined;
    writePacingMs?: number | undefined;
  }): void {
    if (limits.maxConcurrent !== undefined) {
      this.maxConcurrent = Math.max(1, Math.floor(limits.maxConcurrent));
    }
    if (limits.maxQueueDepth !== undefined) {
      this.maxQueueDepth = Math.max(1, Math.floor(limits.maxQueueDepth));
    }
    if (limits.writePacingMs !== undefined) {
      this.writePacingMs = Math.max(0, Math.floor(limits.writePacingMs));
    }
    this.schedulePump();
  }

  public recordTelemetry(sample: RateHeaderSample): void {
    this.tracker.record(sample);
  }

  private totalQueued(): number {
    return (
      this.queues['interactive-write'].length +
      this.queues['interactive-read'].length +
      this.queues.background.length
    );
  }

  public schedule<T>(fn: () => Promise<T>, options: ScheduleOptions = {}): Promise<T> {
    const priority = options.priority ?? 'interactive-read';
    const retryableRead = options.retryableRead ?? priority === 'interactive-read';
    const deadlineMs = options.deadlineMs ?? 15_000;
    const deadlineAt = this.nowFn() + deadlineMs;
    const maxRetries = retryableRead ? (options.maxRetries ?? 2) : 0;

    if (options.signal?.aborted) {
      return Promise.reject(new ServiceUnavailableError('Request aborted before scheduling.'));
    }

    if (priority === 'background' && this.tracker.shouldPauseBackground()) {
      return Promise.reject(
        new ServiceUnavailableError(
          'Background maintenance deferred due to GitHub quota reserve.',
          30
        )
      );
    }

    const cooldownMs = this.tracker.getActiveCooldownMs();
    if (cooldownMs > deadlineMs) {
      return Promise.reject(
        new RateLimitError(
          'GitHub rate-limit cooldown exceeds request deadline.',
          Math.ceil(cooldownMs / 1000)
        )
      );
    }

    if (this.totalQueued() >= this.maxQueueDepth) {
      return Promise.reject(
        new ServiceUnavailableError('GitHub operation scheduler queue is saturated.', 2)
      );
    }

    return new Promise<T>((resolve, reject) => {
      const op: QueuedOp = {
        priority,
        retryableRead,
        deadlineAt,
        maxRetries,
        signal: options.signal,
        fail: (err) => reject(err),
        run: () => {
          void this.executeWithBackoff(fn, op)
            .finally(() => {
              this.activeCount = Math.max(0, this.activeCount - 1);
              this.schedulePump();
            })
            .then(resolve, reject);
        },
      };

      this.queues[priority].push(op);
      this.schedulePump();
    });
  }

  private async executeWithBackoff<T>(fn: () => Promise<T>, op: QueuedOp): Promise<T> {
    let attempt = 0;

    while (true) {
      if (op.signal?.aborted) {
        throw new ServiceUnavailableError('Scheduled request aborted.');
      }

      const now = this.nowFn();
      if (now >= op.deadlineAt) {
        throw new ServiceUnavailableError('Request deadline exceeded in scheduler.', 2);
      }

      const cooldownMs = this.tracker.getActiveCooldownMs();
      if (cooldownMs > 0) {
        if (now + cooldownMs > op.deadlineAt) {
          throw new RateLimitError(
            'GitHub rate-limit cooldown exceeds remaining request deadline.',
            Math.ceil(cooldownMs / 1000)
          );
        }
        await sleep(cooldownMs, op.signal);
      }

      if (op.priority === 'interactive-write' && this.writePacingMs > 0) {
        const sinceLastWrite = this.nowFn() - this.lastWriteStartedAt;
        if (sinceLastWrite < this.writePacingMs) {
          const paceWait = this.writePacingMs - sinceLastWrite;
          if (this.nowFn() + paceWait <= op.deadlineAt) {
            await sleep(paceWait, op.signal);
          }
        }
        this.lastWriteStartedAt = this.nowFn();
      }

      this.requestsTotal++;
      try {
        return await fn();
      } catch (err) {
        const canRetry =
          op.retryableRead &&
          attempt < op.maxRetries &&
          (err instanceof RateLimitError ||
            (err instanceof ServiceUnavailableError && err.retryable));

        if (!canRetry) {
          this.failuresTotal++;
          throw err;
        }

        attempt++;
        this.retriesTotal++;

        const retryAfterMs =
          err instanceof RateLimitError && err.retryAfterSeconds !== undefined
            ? err.retryAfterSeconds * 1000
            : 0;
        const expCap = this.baseBackoffMs * Math.pow(2, attempt - 1);
        const jitterWait = Math.floor(this.randomFn() * expCap) + 1;
        const waitMs = Math.max(retryAfterMs, jitterWait);

        if (this.nowFn() + waitMs >= op.deadlineAt) {
          this.failuresTotal++;
          throw err;
        }

        await sleep(waitMs, op.signal);
      }
    }
  }

  private schedulePump(): void {
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      this.pump();
    });
  }

  private dequeueNext(): QueuedOp | undefined {
    const hasWrite = this.queues['interactive-write'].length > 0;
    const hasRead = this.queues['interactive-read'].length > 0;
    const hasBg = this.queues.background.length > 0;

    if (hasBg && !this.tracker.shouldPauseBackground()) {
      if (this.interactiveStreak >= this.backgroundAgingThreshold || (!hasWrite && !hasRead)) {
        this.interactiveStreak = 0;
        return this.queues.background.shift();
      }
    }

    if (hasWrite) {
      this.interactiveStreak++;
      return this.queues['interactive-write'].shift();
    }
    if (hasRead) {
      this.interactiveStreak++;
      return this.queues['interactive-read'].shift();
    }
    if (hasBg && !this.tracker.shouldPauseBackground()) {
      this.interactiveStreak = 0;
      return this.queues.background.shift();
    }
    return undefined;
  }

  private pump(): void {
    const now = this.nowFn();
    // Prune expired queue items promptly so callers don't wait past deadlines.
    for (const lane of Object.values(this.queues)) {
      for (let i = lane.length - 1; i >= 0; i--) {
        const item = lane[i]!;
        if (item.signal?.aborted) {
          lane.splice(i, 1);
          item.fail(new ServiceUnavailableError('Request aborted while queued.'));
        } else if (now >= item.deadlineAt) {
          lane.splice(i, 1);
          item.fail(new ServiceUnavailableError('Request deadline expired in queue.', 2));
        }
      }
    }

    while (this.activeCount < this.maxConcurrent) {
      const next = this.dequeueNext();
      if (!next) break;
      this.activeCount++;
      next.run();
    }
  }

  /**
   * Internal execution wrapper releasing slot and re-pumping upon completion.
   */
  public scheduleTracked<T>(fn: () => Promise<T>, options: ScheduleOptions = {}): Promise<T> {
    return this.schedule(fn, options);
  }

  public getMetrics(): SchedulerMetricsSnapshot {
    return {
      requestsTotal: this.requestsTotal,
      retriesTotal: this.retriesTotal,
      failuresTotal: this.failuresTotal,
      activeCount: this.activeCount,
      queueDepthByPriority: {
        'interactive-write': this.queues['interactive-write'].length,
        'interactive-read': this.queues['interactive-read'].length,
        background: this.queues.background.length,
      },
      quota: this.tracker.getSnapshot(),
    };
  }
}
