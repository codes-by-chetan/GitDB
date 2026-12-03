import { SchemaValidationError, type ValidationIssue } from './errors.js';
import { assertImmutableId } from './object-id.js';

/** Fields reserved and maintained exclusively by the GitDB engine in v1. */
export const RESERVED_DOCUMENT_FIELDS = ['_id', 'createdAt', 'updatedAt'] as const;

/** Object property keys disallowed anywhere in documents to prevent prototype pollution. */
export const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const DEFAULT_MAX_DOCUMENT_BYTES = 512 * 1024;
export const DEFAULT_MAX_NESTING_DEPTH = 32;

export interface SanitizeOptions {
  maxDepth?: number | undefined;
}

export interface PreparePayloadOptions {
  mode: 'create' | 'patch' | 'put';
  existingId?: string | undefined;
  maxDepth?: number | undefined;
  maxBytes?: number | undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeNode(value: unknown, path: string, depth: number, maxDepth: number): unknown {
  if (depth > maxDepth) {
    throw new SchemaValidationError(`Document nesting depth exceeds limit (${maxDepth}).`, [
      {
        path: path || '$',
        code: 'max_depth_exceeded',
        message: `Nesting depth exceeds maximum of ${maxDepth}.`,
      },
    ]);
  }

  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new SchemaValidationError(`Non-finite number at "${path || '$'}".`, [
        {
          path: path || '$',
          code: 'invalid_number',
          message: 'JSON numbers must be finite.',
        },
      ]);
    }
    return value;
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new SchemaValidationError(`Invalid Date at "${path || '$'}".`, [
        {
          path: path || '$',
          code: 'invalid_date',
          message: 'Date value is invalid.',
        },
      ]);
    }
    return value.toISOString();
  }

  if (Array.isArray(value)) {
    return value.map((item, idx) => {
      if (item === undefined) {
        throw new SchemaValidationError(
          `Unsupported undefined array element at "${path}[${idx}]".`,
          [
            {
              path: `${path}[${idx}]`,
              code: 'invalid_value',
              message: 'Array elements cannot be undefined.',
            },
          ]
        );
      }
      return sanitizeNode(item, `${path}[${idx}]`, depth + 1, maxDepth);
    });
  }

  if (!isPlainObject(value)) {
    throw new SchemaValidationError(`Unsupported non-JSON value at "${path || '$'}".`, [
      {
        path: path || '$',
        code: 'unsupported_type',
        message: 'Value must be a JSON-serializable primitive, array, or plain object.',
      },
    ]);
  }

  const sanitized: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(value)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) {
      throw new SchemaValidationError(`Disallowed unsafe key "${key}" at "${path || '$'}".`, [
        {
          path: path ? `${path}.${key}` : key,
          code: 'unsafe_key',
          message: `Property key "${key}" is disallowed.`,
        },
      ]);
    }

    const propValue = value[key];
    if (propValue === undefined) {
      continue;
    }

    const childPath = path ? `${path}.${key}` : key;
    Object.defineProperty(sanitized, key, {
      value: sanitizeNode(propValue, childPath, depth + 1, maxDepth),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return sanitized;
}

/**
 * Recursively sanitizes an object payload against prototype pollution, unsafe keys, non-JSON values,
 * and excessive nesting depth.
 */
export function sanitizePayload(
  payload: unknown,
  options: SanitizeOptions = {}
): Record<string, unknown> {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_NESTING_DEPTH;
  if (!isPlainObject(payload)) {
    throw new SchemaValidationError('Document payload must be a plain JSON object.', [
      {
        path: '$',
        code: 'invalid_root_type',
        message: 'Expected a plain JSON object.',
      },
    ]);
  }

  return sanitizeNode(payload, '', 0, maxDepth) as Record<string, unknown>;
}

/**
 * Measures UTF-8 serialized JSON byte length and rejects payloads exceeding `maxBytes`.
 */
export function assertDocumentSizeWithinLimit(
  value: Record<string, unknown>,
  maxBytes = DEFAULT_MAX_DOCUMENT_BYTES
): number {
  const serialized = JSON.stringify(value);
  const byteLength = new TextEncoder().encode(serialized).byteLength;
  if (byteLength > maxBytes) {
    throw new SchemaValidationError(
      `Document size (${byteLength} bytes) exceeds limit (${maxBytes} bytes).`,
      [
        {
          path: '$',
          code: 'document_too_large',
          message: `Serialized document size ${byteLength} bytes exceeds ${maxBytes} bytes.`,
        },
      ]
    );
  }
  return byteLength;
}

/**
 * Sanitizes a user payload, enforces reserved-field policies (`_id`, `createdAt`, `updatedAt`),
 * and validates serialized byte size. Returns a clean copy containing only user fields.
 */
export function prepareUserPayload(
  rawPayload: unknown,
  options: PreparePayloadOptions
): Record<string, unknown> {
  const clean = sanitizePayload(rawPayload, { maxDepth: options.maxDepth });
  const issues: ValidationIssue[] = [];

  if (options.mode === 'create') {
    for (const reserved of RESERVED_DOCUMENT_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(clean, reserved)) {
        issues.push({
          path: reserved,
          code: 'reserved_field',
          message: `Engine-managed field "${reserved}" cannot be supplied on create.`,
        });
      }
    }
    if (issues.length > 0) {
      throw new SchemaValidationError('Payload contains engine-managed fields.', issues);
    }
  } else {
    if (!options.existingId) {
      throw new SchemaValidationError('existingId is required for update/replace validation.');
    }
    assertImmutableId(options.existingId, clean);
    // Strip engine-managed fields on PATCH/PUT so round-tripped documents do not fail or spoof timestamps.
    delete clean['_id'];
    delete clean['createdAt'];
    delete clean['updatedAt'];
  }

  assertDocumentSizeWithinLimit(clean, options.maxBytes);
  return clean;
}
