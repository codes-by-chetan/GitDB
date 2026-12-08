import type { ValidationIssue } from '@gitdb/schema';

export interface GitDBClientErrorOptions {
  status: number;
  code: string;
  retryable: boolean;
  retryAfterSeconds?: number | undefined;
  details?: Record<string, unknown> | undefined;
  cause?: unknown;
}

/**
 * Base typed error thrown by `@gitdb/client` across HTTP, validation, auth, and conflict paths.
 */
export class GitDBClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly retryAfterSeconds?: number | undefined;
  public readonly details?: Record<string, unknown> | undefined;

  constructor(message: string, options: GitDBClientErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = this.constructor.name;
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.details = options.details;
  }
}

export class GitDBAuthError extends GitDBClientError {
  constructor(message: string, status: 401 | 403 = 401, details?: Record<string, unknown>) {
    super(message, {
      status,
      code: status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED',
      retryable: false,
      details,
    });
  }
}

export class GitDBNotFoundError extends GitDBClientError {
  constructor(message = 'Document or collection not found.') {
    super(message, {
      status: 404,
      code: 'NOT_FOUND',
      retryable: false,
    });
  }
}

export class GitDBConflictError extends GitDBClientError {
  constructor(
    message = 'Repository write conflict.',
    details?: Record<string, unknown>,
    code = 'CONFLICT'
  ) {
    super(message, {
      status: 409,
      code,
      retryable: false,
      details,
    });
  }
}

export class GitDBUniqueConstraintError extends GitDBConflictError {
  public readonly indexName?: string | undefined;
  public readonly fields?: string[] | undefined;
  public readonly existingId?: string | undefined;

  constructor(message = 'Unique constraint violation.', details?: Record<string, unknown>) {
    super(message, details, 'UNIQUE_CONSTRAINT_VIOLATION');
    if (details) {
      if (typeof details['indexName'] === 'string') this.indexName = details['indexName'];
      if (Array.isArray(details['fields'])) {
        this.fields = details['fields'].filter((f): f is string => typeof f === 'string');
      }
      if (typeof details['existingId'] === 'string') this.existingId = details['existingId'];
    }
  }
}

export class GitDBReferentialIntegrityError extends GitDBConflictError {
  constructor(message = 'Referential integrity conflict.', details?: Record<string, unknown>) {
    super(message, details, 'REFERENTIAL_INTEGRITY_CONFLICT');
  }
}

export class GitDBPreconditionError extends GitDBClientError {
  constructor(
    message = 'Document revision precondition failed.',
    details?: Record<string, unknown>
  ) {
    super(message, {
      status: 412,
      code: 'PRECONDITION_FAILED',
      retryable: false,
      details,
    });
  }
}

export class GitDBValidationError extends GitDBClientError {
  public readonly issues: readonly ValidationIssue[];

  constructor(
    message = 'Validation failed.',
    issues: readonly ValidationIssue[] = [],
    details?: Record<string, unknown>,
    code = 'VALIDATION_ERROR'
  ) {
    super(message, {
      status: 422,
      code,
      retryable: false,
      details,
    });
    this.issues = issues;
  }
}

export class GitDBInvalidReferenceError extends GitDBValidationError {
  constructor(message = 'Referenced document does not exist.', details?: Record<string, unknown>) {
    super(message, [], details, 'INVALID_REFERENCE');
  }
}

export class GitDBCascadeLimitError extends GitDBValidationError {
  constructor(
    message = 'Cascade delete exceeded configured limit.',
    details?: Record<string, unknown>
  ) {
    super(message, [], details, 'CASCADE_LIMIT_EXCEEDED');
  }
}

export class GitDBQueryScanLimitError extends GitDBValidationError {
  constructor(
    message = 'Query scan exceeded configured limit.',
    details?: Record<string, unknown>
  ) {
    super(message, [], details, 'QUERY_SCAN_LIMIT_EXCEEDED');
  }
}

export class GitDBRateLimitError extends GitDBClientError {
  constructor(message = 'Rate limit exceeded.', retryAfterSeconds?: number) {
    super(message, {
      status: 429,
      code: 'RATE_LIMITED',
      retryable: true,
      retryAfterSeconds,
    });
  }
}

export class GitDBUnavailableError extends GitDBClientError {
  constructor(
    message = 'GitDB service temporarily unavailable.',
    status = 503,
    retryAfterSeconds?: number
  ) {
    super(message, {
      status,
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
      retryAfterSeconds,
    });
  }
}

export class GitDBTimeoutError extends GitDBClientError {
  constructor(message = 'GitDB request timed out.', cause?: unknown) {
    super(message, {
      status: 408,
      code: 'REQUEST_TIMEOUT',
      retryable: false,
      cause,
    });
  }
}

function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get('retry-after');
  if (!raw) return undefined;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

/**
 * Maps HTTP responses (including non-JSON upstream proxy 502/504 responses) to typed client errors.
 */
export async function parseServerErrorResponse(response: Response): Promise<GitDBClientError> {
  const status = response.status;
  const retryAfter = parseRetryAfter(response.headers);

  let code = 'HTTP_ERROR';
  let message = `GitDB request failed with HTTP ${status}.`;
  let details: Record<string, unknown> | undefined;
  let retryable = status >= 500 || status === 429;
  let issues: ValidationIssue[] = [];

  try {
    const rawText = await response.text();
    if (rawText.trim().startsWith('{')) {
      const parsed = JSON.parse(rawText) as {
        error?: {
          code?: unknown;
          message?: unknown;
          retryable?: unknown;
          details?: Record<string, unknown> | undefined;
        };
      };
      if (parsed?.error) {
        if (typeof parsed.error.code === 'string') code = parsed.error.code;
        if (typeof parsed.error.message === 'string') message = parsed.error.message;
        if (typeof parsed.error.retryable === 'boolean') retryable = parsed.error.retryable;
        if (parsed.error.details && typeof parsed.error.details === 'object') {
          details = parsed.error.details;
          const rawIssues = details['issues'];
          if (Array.isArray(rawIssues)) {
            issues = rawIssues as ValidationIssue[];
          }
        }
      }
    }
  } catch {
    // Handle HTML or non-JSON proxy error pages cleanly.
  }

  switch (status) {
    case 401:
      return new GitDBAuthError(message, 401, details);
    case 403:
      return new GitDBAuthError(message, 403, details);
    case 404:
      return new GitDBNotFoundError(message);
    case 409:
      if (code === 'UNIQUE_CONSTRAINT_VIOLATION') {
        return new GitDBUniqueConstraintError(message, details);
      }
      if (code === 'REFERENTIAL_INTEGRITY_CONFLICT') {
        return new GitDBReferentialIntegrityError(message, details);
      }
      return new GitDBConflictError(message, details);
    case 412:
      return new GitDBPreconditionError(message, details);
    case 422:
      if (code === 'INVALID_REFERENCE') {
        return new GitDBInvalidReferenceError(message, details);
      }
      if (code === 'CASCADE_LIMIT_EXCEEDED') {
        return new GitDBCascadeLimitError(message, details);
      }
      if (code === 'QUERY_SCAN_LIMIT_EXCEEDED') {
        return new GitDBQueryScanLimitError(message, details);
      }
      return new GitDBValidationError(message, issues, details);
    case 400:
    case 413:
      return new GitDBValidationError(message, issues, details);
    case 429:
      return new GitDBRateLimitError(message, retryAfter);
    case 502:
    case 503:
    case 504:
      return new GitDBUnavailableError(message, status, retryAfter);
    default:
      return new GitDBClientError(message, {
        status,
        code,
        retryable,
        retryAfterSeconds: retryAfter,
        details,
      });
  }
}
