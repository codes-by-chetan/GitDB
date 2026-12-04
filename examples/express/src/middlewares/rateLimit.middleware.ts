import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ApiError } from '../utils/ApiError.js';

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message?: string | undefined;
}

export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  const buckets = new Map<string, Bucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${clientIp}`;

    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = {
        count: 0,
        resetAt: now + options.windowMs,
      };
      buckets.set(key, bucket);
    }

    // Periodically bound map size so long-lived dev processes do not retain stale keys
    if (buckets.size > 2000) {
      for (const [entryKey, entryVal] of buckets.entries()) {
        if (now >= entryVal.resetAt) {
          buckets.delete(entryKey);
        }
      }
    }

    bucket.count += 1;
    const remaining = Math.max(0, options.maxRequests - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (bucket.count > options.maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      next(
        new ApiError(
          429,
          options.message ?? 'Too many authentication attempts. Please wait a moment and retry.',
          'RATE_LIMITED',
          { retryAfterSeconds }
        )
      );
      return;
    }

    next();
  };
}
