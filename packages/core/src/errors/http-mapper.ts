import { SchemaValidationError } from '@gitdb/schema';
import { GitDBError, type GitDBErrorCode } from './domain-error.js';

export interface PublicErrorBody {
  error: {
    code: GitDBErrorCode;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown> | undefined;
  };
}

export interface MappedHttpError {
  statusCode: number;
  headers: Record<string, string>;
  body: PublicErrorBody;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /github_pat_[A-Za-z0-9_]+/g,
  /gh[pousr]_[A-Za-z0-9_]+/g,
  /gdb_(?:live|test)_[A-Za-z0-9_-]+/g,
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /Basic\s+[A-Za-z0-9+/=]+/gi,
  /https:\/\/[^/\s:@]+:[^/\s@]+@/gi,
];

/**
 * Scrubs known credential patterns and explicit runtime secrets from text before logging or HTTP output.
 */
export function redactSensitiveStrings(
  input: string,
  extraSecrets: readonly string[] = []
): string {
  let output = input;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, (match) => {
      if (match.toLowerCase().startsWith('bearer ')) {
        return 'Bearer [REDACTED]';
      }
      if (match.toLowerCase().startsWith('basic ')) {
        return 'Basic [REDACTED]';
      }
      if (match.toLowerCase().startsWith('https://')) {
        return 'https://[REDACTED]@';
      }
      return '[REDACTED]';
    });
  }

  for (const secret of extraSecrets) {
    if (secret.length >= 6 && output.includes(secret)) {
      output = output.split(secret).join('[REDACTED]');
    }
  }

  return output;
}

function sanitizeDetails(value: unknown, extraSecrets: readonly string[]): unknown {
  if (typeof value === 'string') {
    return redactSensitiveStrings(value, extraSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDetails(item, extraSecrets));
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/token|secret|password|pat|authorization|encryptionkey/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeDetails(v, extraSecrets);
      }
    }
    return out;
  }
  return value;
}

/**
 * Converts any thrown error into a safe HTTP error response guaranteed never to leak secrets
 * or unfiltered upstream GitHub payloads.
 */
export function toPublicErrorPayload(
  err: unknown,
  extraSecrets: readonly string[] = []
): MappedHttpError {
  if (err instanceof SchemaValidationError) {
    return {
      statusCode: 422,
      headers: {},
      body: {
        error: {
          code: 'VALIDATION_ERROR',
          message: redactSensitiveStrings(err.message, extraSecrets),
          retryable: false,
          details: {
            issues: sanitizeDetails(err.issues, extraSecrets),
          },
        },
      },
    };
  }

  if (err instanceof GitDBError) {
    const headers: Record<string, string> = {};
    if (err.retryAfterSeconds !== undefined && err.retryAfterSeconds > 0) {
      headers['Retry-After'] = String(Math.ceil(err.retryAfterSeconds));
    }

    return {
      statusCode: err.httpStatus,
      headers,
      body: {
        error: {
          code: err.code,
          message: redactSensitiveStrings(err.publicMessage, extraSecrets),
          retryable: err.retryable,
          ...(err.details
            ? { details: sanitizeDetails(err.details, extraSecrets) as Record<string, unknown> }
            : {}),
        },
      },
    };
  }

  return {
    statusCode: 500,
    headers: {},
    body: {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred.',
        retryable: false,
      },
    },
  };
}
