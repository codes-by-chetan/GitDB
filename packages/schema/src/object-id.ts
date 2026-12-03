import { ObjectId } from 'bson';
import { SchemaValidationError } from './errors.js';

/** Canonical v1 ObjectId format: 24 lowercase hex characters. */
export const OBJECT_ID_REGEX = /^[0-9a-f]{24}$/;

/**
 * Generates a new MongoDB-compatible 12-byte BSON ObjectId as a 24-character lowercase hex string.
 */
export function generateObjectId(): string {
  return new ObjectId().toHexString();
}

/**
 * Checks whether an arbitrary value is a valid 24-character lowercase hex ObjectId string.
 */
export function isValidObjectId(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID_REGEX.test(value);
}

/**
 * Validates and returns a canonical ObjectId string, throwing `SchemaValidationError` otherwise.
 */
export function assertValidObjectId(value: unknown, fieldPath = '_id'): string {
  if (!isValidObjectId(value)) {
    throw new SchemaValidationError(`Invalid ObjectId at "${fieldPath}".`, [
      {
        path: fieldPath,
        code: 'invalid_object_id',
        message: 'Expected a 24-character lowercase hexadecimal ObjectId string.',
      },
    ]);
  }
  return value;
}

/**
 * Ensures an update or replacement payload does not attempt to modify the immutable `_id` field.
 */
export function assertImmutableId(
  existingId: string,
  incomingPayload: Record<string, unknown>
): void {
  if (!Object.prototype.hasOwnProperty.call(incomingPayload, '_id')) {
    return;
  }

  const incomingId = incomingPayload['_id'];
  if (incomingId === undefined || incomingId === existingId) {
    return;
  }

  throw new SchemaValidationError('Document "_id" is immutable and cannot be modified.', [
    {
      path: '_id',
      code: 'immutable_field',
      message: 'Document "_id" cannot be modified after creation.',
    },
  ]);
}
