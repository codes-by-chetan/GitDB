import type { NextFunction, Request, Response } from 'express';
import {
  GitDBAuthError,
  GitDBClientError,
  GitDBConflictError,
  GitDBNotFoundError,
  GitDBPreconditionError,
  GitDBRateLimitError,
  GitDBTimeoutError,
  GitDBValidationError,
} from '@gitdb/client';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { getRequestId } from './requestLogger.middleware.js';

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new ApiError(404, `Route not found: ${req.method} ${req.originalUrl}`, 'ROUTE_NOT_FOUND'));
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = getRequestId(req);

  if (err instanceof ApiError) {
    res.status(err.statusCode).json(
      new ApiResponse(err.statusCode, err.details ?? null, err.message, {
        code: err.code,
        requestId,
      })
    );
    return;
  }

  if (
    err instanceof SyntaxError &&
    'status' in err &&
    (err as { status?: number }).status === 400
  ) {
    res.status(400).json(
      new ApiResponse(400, null, 'Malformed JSON request payload.', {
        code: 'INVALID_JSON',
        requestId,
      })
    );
    return;
  }

  if (err instanceof GitDBValidationError) {
    res.status(422).json(
      new ApiResponse(422, { issues: err.issues }, err.message, {
        code: err.code,
        requestId,
      })
    );
    return;
  }

  if (err instanceof GitDBNotFoundError) {
    res.status(404).json(
      new ApiResponse(404, null, err.message, {
        code: err.code,
        requestId,
      })
    );
    return;
  }

  if (err instanceof GitDBPreconditionError) {
    res.status(412).json(
      new ApiResponse(
        412,
        err.details ?? null,
        `${err.message} Refresh the document to obtain the latest revision ETag before retrying.`,
        {
          code: err.code,
          requestId,
        }
      )
    );
    return;
  }

  if (err instanceof GitDBConflictError) {
    res.status(409).json(
      new ApiResponse(409, err.details ?? null, err.message, {
        code: err.code,
        requestId,
      })
    );
    return;
  }

  if (err instanceof GitDBAuthError) {
    res.status(502).json(
      new ApiResponse(
        502,
        { gitdbStatus: err.status },
        `GitDB authentication failed (${err.status}): verify GITDB_API_KEY scopes (collections:read, documents:read, documents:write, documents:delete).`,
        {
          code: 'UPSTREAM_GITDB_AUTH_ERROR',
          requestId,
        }
      )
    );
    return;
  }

  if (err instanceof GitDBRateLimitError) {
    if (err.retryAfterSeconds) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
    }
    res.status(429).json(
      new ApiResponse(429, null, err.message, {
        code: err.code,
        requestId,
      })
    );
    return;
  }

  if (err instanceof GitDBTimeoutError) {
    res.status(504).json(
      new ApiResponse(504, null, err.message, {
        code: err.code,
        requestId,
      })
    );
    return;
  }

  if (err instanceof GitDBClientError) {
    const status = err.status >= 400 && err.status < 600 ? err.status : 502;
    res.status(status).json(
      new ApiResponse(status, err.details ?? null, err.message, {
        code: err.code,
        requestId,
      })
    );
    return;
  }

  const fallbackMessage =
    err instanceof Error && process.env['NODE_ENV'] !== 'production'
      ? err.message
      : 'Internal Express example server error.';
  if (process.env['NODE_ENV'] !== 'test') {
    console.error('[express-example] Unhandled error:', err);
  }
  res.status(500).json(
    new ApiResponse(500, null, fallbackMessage, {
      code: 'INTERNAL_ERROR',
      requestId,
    })
  );
}
