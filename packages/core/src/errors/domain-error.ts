export type GitDBErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PRECONDITION_FAILED'
  | 'UNIQUE_CONSTRAINT_VIOLATION'
  | 'INVALID_REFERENCE'
  | 'REFERENTIAL_INTEGRITY_CONFLICT'
  | 'CASCADE_LIMIT_EXCEEDED'
  | 'QUERY_SCAN_LIMIT_EXCEEDED'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'PREFLIGHT_FAILED'
  | 'MEMORY_PRESSURE'
  | 'CONFIGURATION_ERROR'
  | 'PROVIDER_ERROR'
  | 'INTERNAL_ERROR';

export interface GitDBErrorOptions {
  code: GitDBErrorCode;
  httpStatus: number;
  retryable?: boolean | undefined;
  retryAfterSeconds?: number | undefined;
  publicMessage?: string | undefined;
  details?: Record<string, unknown> | undefined;
  cause?: unknown;
}

/**
 * Base typed domain error mapped safely across core, providers, Fastify transport, and client SDK.
 */
export class GitDBError extends Error {
  public readonly code: GitDBErrorCode;
  public readonly httpStatus: number;
  public readonly retryable: boolean;
  public readonly retryAfterSeconds?: number | undefined;
  public readonly publicMessage: string;
  public readonly details?: Record<string, unknown> | undefined;

  constructor(message: string, options: GitDBErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = this.constructor.name;
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.retryable = options.retryable ?? false;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.publicMessage = options.publicMessage ?? message;
    this.details = options.details;
  }
}

export class ValidationError extends GitDBError {
  constructor(message: string, details?: Record<string, unknown>, cause?: unknown) {
    super(message, {
      code: 'VALIDATION_ERROR',
      httpStatus: 422,
      retryable: false,
      details,
      cause,
    });
  }
}

export class UnauthorizedError extends GitDBError {
  constructor(message = 'Authentication required.', cause?: unknown) {
    super(message, {
      code: 'UNAUTHORIZED',
      httpStatus: 401,
      retryable: false,
      cause,
    });
  }
}

export class ForbiddenError extends GitDBError {
  constructor(
    message = 'Operation forbidden.',
    details?: Record<string, unknown>,
    cause?: unknown
  ) {
    super(message, {
      code: 'FORBIDDEN',
      httpStatus: 403,
      retryable: false,
      details,
      cause,
    });
  }
}

export class NotFoundError extends GitDBError {
  constructor(message = 'Requested resource was not found.', cause?: unknown) {
    super(message, {
      code: 'NOT_FOUND',
      httpStatus: 404,
      retryable: false,
      cause,
    });
  }
}

export class ConflictError extends GitDBError {
  constructor(
    message = 'Repository write conflict.',
    details?: Record<string, unknown>,
    cause?: unknown
  ) {
    super(message, {
      code: 'CONFLICT',
      httpStatus: 409,
      retryable: false,
      details,
      cause,
    });
  }
}

export class UniqueConstraintError extends GitDBError {
  constructor(
    message: string,
    details: {
      collection: string;
      indexName: string;
      fields: readonly string[];
      database?: string | undefined;
      existingId?: string | undefined;
    },
    cause?: unknown
  ) {
    super(message, {
      code: 'UNIQUE_CONSTRAINT_VIOLATION',
      httpStatus: 409,
      retryable: false,
      details,
      cause,
    });
  }
}

export class InvalidReferenceError extends GitDBError {
  constructor(
    message: string,
    details: {
      database: string;
      collection: string;
      fieldPath: string;
      targetDatabase: string;
      targetCollection: string;
      missingIds: readonly string[];
    },
    cause?: unknown
  ) {
    super(message, {
      code: 'INVALID_REFERENCE',
      httpStatus: 422,
      retryable: false,
      details,
      cause,
    });
  }
}

export class ReferentialIntegrityError extends GitDBError {
  constructor(
    message: string,
    details: {
      database: string;
      collection: string;
      id: string;
      blockedBy: ReadonlyArray<{
        sourceDatabase: string;
        sourceCollection: string;
        fieldPath: string;
        childCount: number;
      }>;
    },
    cause?: unknown
  ) {
    super(message, {
      code: 'REFERENTIAL_INTEGRITY_CONFLICT',
      httpStatus: 409,
      retryable: false,
      details,
      cause,
    });
  }
}

export class CascadeLimitError extends GitDBError {
  constructor(
    message: string,
    details: {
      database: string;
      collection: string;
      id: string;
      limit: number;
      actual: number;
      kind: 'docs' | 'depth' | 'batch';
    },
    cause?: unknown
  ) {
    super(message, {
      code: 'CASCADE_LIMIT_EXCEEDED',
      httpStatus: 422,
      retryable: false,
      details,
      cause,
    });
  }
}

export class QueryScanLimitError extends GitDBError {
  constructor(
    message: string,
    details: {
      database: string;
      collection: string;
      scanned: number;
      maxScanDocs: number;
      apiCalls: number;
      maxApiCallsPerQuery: number;
    },
    cause?: unknown
  ) {
    super(message, {
      code: 'QUERY_SCAN_LIMIT_EXCEEDED',
      httpStatus: 422,
      retryable: false,
      details,
      cause,
    });
  }
}

export class PreconditionFailedError extends GitDBError {
  constructor(
    message = 'Document revision precondition failed.',
    details?: Record<string, unknown>,
    cause?: unknown
  ) {
    super(message, {
      code: 'PRECONDITION_FAILED',
      httpStatus: 412,
      retryable: false,
      details,
      cause,
    });
  }
}

export class RateLimitError extends GitDBError {
  constructor(
    message = 'Rate limit exceeded.',
    retryAfterSeconds?: number,
    details?: Record<string, unknown>,
    cause?: unknown
  ) {
    super(message, {
      code: 'RATE_LIMITED',
      httpStatus: 429,
      retryable: true,
      retryAfterSeconds,
      details,
      cause,
    });
  }
}

export class ServiceUnavailableError extends GitDBError {
  constructor(
    message = 'Service temporarily unavailable.',
    retryAfterSeconds?: number,
    details?: Record<string, unknown>,
    cause?: unknown
  ) {
    super(message, {
      code: 'SERVICE_UNAVAILABLE',
      httpStatus: 503,
      retryable: true,
      retryAfterSeconds,
      details,
      cause,
    });
  }
}

export class PreflightFailedError extends GitDBError {
  constructor(
    message = 'Storage mode preflight check failed.',
    details?: Record<string, unknown>,
    cause?: unknown
  ) {
    super(message, {
      code: 'PREFLIGHT_FAILED',
      httpStatus: 409,
      retryable: false,
      details,
      cause,
    });
  }
}

export class MemoryPressureError extends GitDBError {
  constructor(
    message = 'Server is under critical memory pressure.',
    retryAfterSeconds = 5,
    cause?: unknown
  ) {
    super(message, {
      code: 'MEMORY_PRESSURE',
      httpStatus: 503,
      retryable: true,
      retryAfterSeconds,
      cause,
    });
  }
}

export class ConfigurationError extends GitDBError {
  constructor(message: string, details?: Record<string, unknown>, cause?: unknown) {
    super(message, {
      code: 'CONFIGURATION_ERROR',
      httpStatus: 500,
      retryable: false,
      details,
      cause,
    });
  }
}

export class ProviderError extends GitDBError {
  constructor(
    message = 'Upstream storage provider failed.',
    options: {
      httpStatus?: number | undefined;
      retryable?: boolean | undefined;
      retryAfterSeconds?: number | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: unknown;
    } = {}
  ) {
    super(message, {
      code: 'PROVIDER_ERROR',
      httpStatus: options.httpStatus ?? 503,
      retryable: options.retryable ?? false,
      retryAfterSeconds: options.retryAfterSeconds,
      details: options.details,
      cause: options.cause,
    });
  }
}
