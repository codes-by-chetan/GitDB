import { RateLimitError } from '@gitdb/core';

export interface RateLimiterOptions {
  windowMs?: number | undefined;
  maxRequests?: number | undefined;
  maxTrackedClients?: number | undefined;
  nowFn?: (() => number) | undefined;
}

interface ClientWindow {
  timestamps: number[];
}

export interface RateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Memory-bounded sliding-window HTTP rate limiter safe for 512 MB deployments.
 * Bounds client tracking table with LRU eviction so abusive IP sweeps cannot leak heap.
 */
export class BoundedSlidingWindowRateLimiter {
  private readonly clients = new Map<string, ClientWindow>();
  private readonly windowMs: number;
  private maxRequests: number;
  private readonly maxTrackedClients: number;
  private readonly nowFn: () => number;

  constructor(options: RateLimiterOptions = {}) {
    this.windowMs = Math.max(1000, options.windowMs ?? 60_000);
    this.maxRequests = Math.max(1, options.maxRequests ?? 120);
    this.maxTrackedClients = Math.max(64, options.maxTrackedClients ?? 4096);
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public setMaxRequests(limit: number): void {
    this.maxRequests = Math.max(1, limit);
  }

  public consume(clientKey: string): RateLimitCheckResult {
    const now = this.nowFn();
    const cutoff = now - this.windowMs;

    let entry = this.clients.get(clientKey);
    if (entry) {
      // Refresh LRU ordering.
      this.clients.delete(clientKey);
      entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);
    } else {
      if (this.clients.size >= this.maxTrackedClients) {
        const oldestKey = this.clients.keys().next().value;
        if (oldestKey !== undefined) {
          this.clients.delete(oldestKey);
        }
      }
      entry = { timestamps: [] };
    }

    this.clients.set(clientKey, entry);

    if (entry.timestamps.length >= this.maxRequests) {
      const oldestInWindow = entry.timestamps[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestInWindow + this.windowMs - now) / 1000)
      );
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    entry.timestamps.push(now);
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - entry.timestamps.length),
      retryAfterSeconds: 0,
    };
  }

  public assertAllowed(clientKey: string): RateLimitCheckResult {
    const res = this.consume(clientKey);
    if (!res.allowed) {
      throw new RateLimitError(
        'Client rate limit exceeded; retry shortly.',
        res.retryAfterSeconds,
        {
          limit: res.limit,
        }
      );
    }
    return res;
  }

  public clear(): void {
    this.clients.clear();
  }
}
