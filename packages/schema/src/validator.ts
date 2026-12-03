import { SchemaValidationError, type ValidationIssue } from './errors.js';
import { prepareUserPayload, UNSAFE_OBJECT_KEYS } from './guards.js';
import type { NormalizedField, Schema, StrictMode } from './schema.js';

export type ValidationResult =
  | { valid: true; value: Record<string, unknown>; issues: readonly [] }
  | { valid: false; issues: readonly ValidationIssue[] };

export interface ValidateDocumentOptions {
  maxDepth?: number | undefined;
  maxBytes?: number | undefined;
}

export interface ValidatePatchOptions extends ValidateDocumentOptions {
  existingId: string;
}

export interface ValidateReplaceOptions extends ValidateDocumentOptions {
  existingId: string;
}

function cloneDefault(value: unknown): unknown {
  const raw: unknown = typeof value === 'function' ? (value as () => unknown)() : value;
  if (raw === undefined) {
    return undefined;
  }
  return structuredClone(raw);
}

function validateValueAgainstField(
  value: unknown,
  field: NormalizedField,
  path: string,
  strict: StrictMode,
  isPartial: boolean,
  issues: ValidationIssue[]
): unknown {
  switch (field.type) {
    case 'string': {
      if (typeof value !== 'string') {
        issues.push({ path, code: 'type_mismatch', message: 'Expected a string.' });
        return value;
      }
      if (field.minLength !== undefined && value.length < field.minLength) {
        issues.push({
          path,
          code: 'min_length',
          message: `String length must be at least ${field.minLength}.`,
        });
      }
      if (field.maxLength !== undefined && value.length > field.maxLength) {
        issues.push({
          path,
          code: 'max_length',
          message: `String length must be at most ${field.maxLength}.`,
        });
      }
      if (field.match && !field.match.test(value)) {
        issues.push({
          path,
          code: 'pattern_mismatch',
          message: `Value does not match pattern ${field.match.source}.`,
        });
      }
      checkEnum(value, field.enumValues, path, issues);
      return value;
    }

    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push({ path, code: 'type_mismatch', message: 'Expected a finite number.' });
        return value;
      }
      if (field.min !== undefined && value < field.min) {
        issues.push({ path, code: 'min_value', message: `Number must be >= ${field.min}.` });
      }
      if (field.max !== undefined && value > field.max) {
        issues.push({ path, code: 'max_value', message: `Number must be <= ${field.max}.` });
      }
      checkEnum(value, field.enumValues, path, issues);
      return value;
    }

    case 'boolean': {
      if (typeof value !== 'boolean') {
        issues.push({ path, code: 'type_mismatch', message: 'Expected a boolean.' });
        return value;
      }
      checkEnum(value, field.enumValues, path, issues);
      return value;
    }

    case 'date': {
      let isoString: string | null = null;
      if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (!Number.isNaN(parsed)) {
          isoString = new Date(parsed).toISOString();
        }
      } else if (value instanceof Date && !Number.isNaN(value.getTime())) {
        isoString = value.toISOString();
      }
      if (isoString === null) {
        issues.push({
          path,
          code: 'invalid_date',
          message: 'Expected a valid ISO-8601 date string or Date instance.',
        });
        return value;
      }
      return isoString;
    }

    case 'array': {
      if (!Array.isArray(value)) {
        issues.push({ path, code: 'type_mismatch', message: 'Expected an array.' });
        return value;
      }
      if (field.minLength !== undefined && value.length < field.minLength) {
        issues.push({
          path,
          code: 'min_items',
          message: `Array must contain at least ${field.minLength} items.`,
        });
      }
      if (field.maxLength !== undefined && value.length > field.maxLength) {
        issues.push({
          path,
          code: 'max_items',
          message: `Array must contain at most ${field.maxLength} items.`,
        });
      }
      if (!field.items) {
        return value;
      }
      return value.map((item, idx) =>
        validateValueAgainstField(item, field.items!, `${path}[${idx}]`, strict, false, issues)
      );
    }

    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        issues.push({ path, code: 'type_mismatch', message: 'Expected an object.' });
        return value;
      }
      if (!field.properties) {
        return value;
      }
      return validateObjectFields(
        value as Record<string, unknown>,
        field.properties,
        strict,
        isPartial,
        path,
        issues
      );
    }
  }
}

function checkEnum(
  value: unknown,
  enumValues: readonly unknown[] | undefined,
  path: string,
  issues: ValidationIssue[]
): void {
  if (!enumValues) {
    return;
  }
  if (!enumValues.includes(value)) {
    issues.push({
      path,
      code: 'enum_mismatch',
      message: `Value must be one of: ${enumValues.map(String).join(', ')}.`,
    });
  }
}

function validateObjectFields(
  input: Record<string, unknown>,
  fields: Readonly<Record<string, NormalizedField>>,
  strict: StrictMode,
  isPartial: boolean,
  prefix: string,
  issues: ValidationIssue[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  for (const [key, fieldSpec] of Object.entries(fields)) {
    const fieldPath = prefix ? `${prefix}.${key}` : key;
    const hasOwn = Object.prototype.hasOwnProperty.call(input, key);
    const rawVal = input[key];

    if (!hasOwn || rawVal === undefined) {
      if (!isPartial) {
        if (fieldSpec.hasDefault) {
          const defVal = cloneDefault(fieldSpec.defaultValue);
          if (defVal !== undefined) {
            out[key] = validateValueAgainstField(
              defVal,
              fieldSpec,
              fieldPath,
              strict,
              false,
              issues
            );
            continue;
          }
        }
        if (fieldSpec.required) {
          issues.push({
            path: fieldPath,
            code: 'required',
            message: `Field "${fieldPath}" is required.`,
          });
        }
      }
      continue;
    }

    if (rawVal === null) {
      if (fieldSpec.required) {
        issues.push({
          path: fieldPath,
          code: 'required',
          message: `Field "${fieldPath}" cannot be null.`,
        });
      }
      continue;
    }

    out[key] = validateValueAgainstField(rawVal, fieldSpec, fieldPath, strict, isPartial, issues);
  }

  for (const key of Object.getOwnPropertyNames(input)) {
    if (UNSAFE_OBJECT_KEYS.has(key) || Object.prototype.hasOwnProperty.call(fields, key)) {
      continue;
    }
    const fieldPath = prefix ? `${prefix}.${key}` : key;
    if (strict === 'throw') {
      issues.push({
        path: fieldPath,
        code: 'unknown_field',
        message: `Field "${fieldPath}" is not defined in schema.`,
      });
    } else if (strict === 'allow') {
      out[key] = input[key];
    }
  }

  return out;
}

function runSchemaValidation(
  schema: Schema | undefined,
  cleanUserPayload: Record<string, unknown>,
  isPartial: boolean
): ValidationResult {
  if (!schema) {
    return { valid: true, value: cleanUserPayload, issues: [] };
  }

  const issues: ValidationIssue[] = [];
  const validated = validateObjectFields(
    cleanUserPayload,
    schema.fields,
    schema.strict,
    isPartial,
    '',
    issues
  );

  if (issues.length > 0) {
    return { valid: false, issues };
  }
  return { valid: true, value: validated, issues: [] };
}

/**
 * Validates and normalizes a creation payload against payload guards and an optional `Schema`.
 */
export function validateCreate(
  schema: Schema | undefined,
  rawPayload: unknown,
  options: ValidateDocumentOptions = {}
): ValidationResult {
  try {
    const clean = prepareUserPayload(rawPayload, {
      mode: 'create',
      maxDepth: options.maxDepth,
      maxBytes: options.maxBytes,
    });
    return runSchemaValidation(schema, clean, false);
  } catch (err) {
    if (err instanceof SchemaValidationError) {
      return { valid: false, issues: err.issues };
    }
    throw err;
  }
}

/**
 * Validates and normalizes a full-replacement (`PUT`) payload against payload guards and an optional `Schema`.
 */
export function validateReplace(
  schema: Schema | undefined,
  rawPayload: unknown,
  options: ValidateReplaceOptions
): ValidationResult {
  try {
    const clean = prepareUserPayload(rawPayload, {
      mode: 'put',
      existingId: options.existingId,
      maxDepth: options.maxDepth,
      maxBytes: options.maxBytes,
    });
    return runSchemaValidation(schema, clean, false);
  } catch (err) {
    if (err instanceof SchemaValidationError) {
      return { valid: false, issues: err.issues };
    }
    throw err;
  }
}

/**
 * Validates a partial update (`PATCH`) payload without requiring omitted schema-required fields.
 */
export function validatePatch(
  schema: Schema | undefined,
  rawPayload: unknown,
  options: ValidatePatchOptions
): ValidationResult {
  try {
    const clean = prepareUserPayload(rawPayload, {
      mode: 'patch',
      existingId: options.existingId,
      maxDepth: options.maxDepth,
      maxBytes: options.maxBytes,
    });
    return runSchemaValidation(schema, clean, true);
  } catch (err) {
    if (err instanceof SchemaValidationError) {
      return { valid: false, issues: err.issues };
    }
    throw err;
  }
}

/**
 * Throws `SchemaValidationError` if a `ValidationResult` failed.
 */
export function assertValidationPassed(result: ValidationResult): Record<string, unknown> {
  if (!result.valid) {
    throw new SchemaValidationError('Document validation failed.', result.issues);
  }
  return result.value;
}
