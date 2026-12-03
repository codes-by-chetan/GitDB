export interface RateHeaderSample {
  limit?: number | undefined;
  remaining?: number | undefined;
  resetEpochSec?: number | undefined;
  retryAfterSeconds?: number | undefined;
  statusCode: number;
  method: string;
}

export interface RateQuotaSnapshot {
  limit?: number | undefined;
  remaining?: number | undefined;
  resetAtEpochMs?: number | undefined;
  cooldownUntilMs: number;
  secondaryThrottlesTotal: number;
  mutationsLastHour: number;
  backgroundPaused: boolean;
}

/**
 * Tracks GitHub primary and secondary rate-limit headers dynamically without hardcoding fixed limits.
 */
export class RateLimitTracker {
  private limit?: number | undefined;
  private remaining?: number | undefined;
  private resetAtEpochMs?: number | undefined;
  private cooldownUntilMs = 0;
  private secondaryThrottlesTotal = 0;
  private readonly mutationTimestamps: number[] = [];
  private readonly nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
  }

  public record(sample: RateHeaderSample): void {
    const now = this.nowFn();

    if (sample.limit !== undefined) {
      this.limit = sample.limit;
    }
    if (sample.remaining !== undefined) {
      this.remaining = sample.remaining;
    }
    if (sample.resetEpochSec !== undefined) {
      this.resetAtEpochMs = sample.resetEpochSec * 1000;
    }

    if (
      sample.method === 'PUT' ||
      sample.method === 'POST' ||
      sample.method === 'DELETE' ||
      sample.method === 'PATCH'
    ) {
      this.mutationTimestamps.push(now);
      this.pruneOldMutations(now);
    }

    if (
      sample.statusCode === 429 ||
      (sample.statusCode === 403 && sample.retryAfterSeconds !== undefined)
    ) {
      this.secondaryThrottlesTotal++;
      const retryMs = (sample.retryAfterSeconds ?? 60) * 1000;
      this.cooldownUntilMs = Math.max(this.cooldownUntilMs, now + retryMs);
    } else if (sample.remaining === 0 && this.resetAtEpochMs !== undefined) {
      this.cooldownUntilMs = Math.max(this.cooldownUntilMs, this.resetAtEpochMs);
    } else if (
      sample.statusCode >= 200 &&
      sample.statusCode < 300 &&
      sample.remaining !== undefined &&
      sample.remaining > 0
    ) {
      if (this.cooldownUntilMs <= now) {
        this.cooldownUntilMs = 0;
      }
    }
  }

  private pruneOldMutations(now: number): void {
    const oneHourAgo = now - 3_600_000;
    while (this.mutationTimestamps.length > 0 && this.mutationTimestamps[0]! < oneHourAgo) {
      this.mutationTimestamps.shift();
    }
  }

  public getActiveCooldownMs(): number {
    return Math.max(0, this.cooldownUntilMs - this.nowFn());
  }

  public shouldPauseBackground(): boolean {
    if (this.getActiveCooldownMs() > 0) {
      return true;
    }
    if (this.limit !== undefined && this.remaining !== undefined) {
      const reserve = Math.max(25, Math.floor(this.limit * 0.1));
      return this.remaining <= reserve;
    }
    return false;
  }

  public getSnapshot(): RateQuotaSnapshot {
    const now = this.nowFn();
    this.pruneOldMutations(now);
    return {
      limit: this.limit,
      remaining: this.remaining,
      resetAtEpochMs: this.resetAtEpochMs,
      cooldownUntilMs: this.cooldownUntilMs,
      secondaryThrottlesTotal: this.secondaryThrottlesTotal,
      mutationsLastHour: this.mutationTimestamps.length,
      backgroundPaused: this.shouldPauseBackground(),
    };
  }
}
