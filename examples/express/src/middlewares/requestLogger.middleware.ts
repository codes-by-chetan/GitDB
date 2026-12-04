import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const requestIdStore = new WeakMap<Request, string>();

export function getRequestId(req: Request): string {
  return requestIdStore.get(req) ?? 'unknown';
}

export function requestLoggerMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incomingId = req.header('x-request-id')?.trim();
  const requestId = incomingId && incomingId.length <= 64 ? incomingId : randomUUID();
  requestIdStore.set(req, requestId);
  res.setHeader('X-Request-Id', requestId);

  const startedAt = process.hrtime.bigint();
  res.on('finish', () => {
    if (!req.originalUrl.startsWith('/api/')) {
      return;
    }
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const summary = {
      requestId,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: Math.round(elapsedMs * 10) / 10,
    };
    if (res.statusCode >= 500) {
      console.error('[express-example]', JSON.stringify(summary));
    } else if (process.env['NODE_ENV'] !== 'test') {
      console.info('[express-example]', JSON.stringify(summary));
    }
  });

  next();
}
