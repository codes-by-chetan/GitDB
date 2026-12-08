import { SchemaValidationError, type ValidationIssue } from './errors.js';
import { prepareUserPayload, UNSAFE_OBJECT_KEYS } from './guards.js';
import { OBJECT_ID_REGEX } from './object-id.js';
import type {
  CompareOperator,
  CrossFieldRule,
  NormalizedField,
  Schema,
  StrictMode,
  StringFormat,
} from './schema.js';

export type ValidationResult =
  | { valid: true; value: Record<string, unknown>; issues: readonly [] }
  | { valid: false; issues: readonly ValidationIssue[] };

export interface ValidateDocumentOptions {
  maxDepth?: number | undefined;
  maxBytes?: number | undefined;
}

export interface ValidatePatchOptions extends ValidateDocumentOptions {
  existingId: string;
  existingDocument?: Record<string, unknown> | undefined;
}

export interface ValidateReplaceOptions extends ValidateDocumentOptions {
  existingId: string;
  existingDocument?: Record<string, unknown> | undefined;
}

const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_FORMAT_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE_FORMAT_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/;

function matchesStringFormat(value: string, format: StringFormat): boolean {
  switch (format) {
    case 'email':
      return value.length <= 320 && EMAIL_FORMAT_REGEX.test(value);
    case 'url': {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    }
    case 'uuid':
      return UUID_FORMAT_REGEX.test(value);
    case 'objectid':
      return OBJECT_ID_REGEX.test(value);
    case 'iso-date':
      return ISO_DATE_FORMAT_REGEX.test(value) && !Number.isNaN(Date.parse(value));
  }
}

function deepEqualValues(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualValues(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object') {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
    const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(objB, k) || !deepEqualValues(objA[k], objB[k])) {
        return false;
      }
    }
    return true;
  }
  return false;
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
  issues: ValidationIssue[],
  existingValue?: unknown
): unknown {
  switch (field.type) {
    case 'string': {
      if (typeof value !== 'string') {
        issues.push({ path, code: 'type_mismatch', message: 'Expected a string.' });
        return value;
      }
      // Apply string normalization before validation constraints and persistence.
      let normalized = value;
      if (field.trim) normalized = normalized.trim();
      if (field.lowercase) normalized = normalized.toLowerCase();
      if (field.uppercase) normalized = normalized.toUpperCase();

      if (field.minLength !== undefined && normalized.length < field.minLength) {
        issues.push({
          path,
          code: 'min_length',
          message: `String length must be at least ${field.minLength}.`,
        });
      }
      if (field.maxLength !== undefined && normalized.length > field.maxLength) {
        issues.push({
          path,
          code: 'max_length',
          message: `String length must be at most ${field.maxLength}.`,
        });
      }
      if (field.format !== undefined && !matchesStringFormat(normalized, field.format)) {
        issues.push({
          path,
          code: 'invalid_format',
          message: `String does not match required "${field.format}" format.`,
        });
      } else if (field.ref !== undefined && !matchesStringFormat(normalized, 'objectid')) {
        issues.push({
          path,
          code: 'invalid_reference_id',
          message: `Reference field "${path}" must be a valid 24-hex ObjectId.`,
        });
      }
      if (field.match && !field.match.test(normalized)) {
        issues.push({
          path,
          code: 'pattern_mismatch',
          message: `Value does not match pattern ${field.match.source}.`,
        });
      }
      checkEnum(normalized, field.enumValues, path, issues);
      return normalized;
    }

    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push({ path, code: 'type_mismatch', message: 'Expected a finite number.' });
        return value;
      }
      if (field.integer && !Number.isInteger(value)) {
        issues.push({ path, code: 'not_integer', message: 'Number must be an integer.' });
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
      const minItems = field.minItems ?? field.minLength;
      const maxItems = field.maxItems ?? field.maxLength;
      if (minItems !== undefined && value.length < minItems) {
        issues.push({
          path,
          code: 'min_items',
          message: `Array must contain at least ${minItems} items.`,
        });
      }
      if (maxItems !== undefined && value.length > maxItems) {
        issues.push({
          path,
          code: 'max_items',
          message: `Array must contain at most ${maxItems} items.`,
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
      const effectiveStrict: StrictMode =
        field.additionalProperties === true
          ? 'allow'
          : field.additionalProperties === false
            ? 'throw'
            : strict;
      if (!field.properties) {
        return value;
      }
      const existingObj =
        typeof existingValue === 'object' && existingValue !== null && !Array.isArray(existingValue)
          ? (existingValue as Record<string, unknown>)
          : undefined;
      return validateObjectFields(
        value as Record<string, unknown>,
        field.properties,
        effectiveStrict,
        isPartial,
        path,
        issues,
        existingObj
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

function assertImmutableUnchanged(
  fieldSpec: NormalizedField,
  fieldPath: string,
  existingObj: Record<string, unknown> | undefined,
  key: string,
  nextValue: unknown,
  isProvided: boolean,
  isPartial: boolean,
  issues: ValidationIssue[]
): void {
  if (!fieldSpec.immutable || !existingObj) {
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(existingObj, key)) {
    return;
  }
  const prevValue = existingObj[key];
  if (prevValue === undefined) {
    return;
  }
  if (!isProvided) {
    if (!isPartial) {
      issues.push({
        path: fieldPath,
        code: 'immutable_field',
        message: `Immutable field "${fieldPath}" cannot be cleared or removed on replace.`,
      });
    }
    return;
  }
  if (!deepEqualValues(nextValue, prevValue)) {
    issues.push({
      path: fieldPath,
      code: 'immutable_field',
      message: `Field "${fieldPath}" is immutable and cannot be modified after creation.`,
    });
  }
}

function validateObjectFields(
  input: Record<string, unknown>,
  fields: Readonly<Record<string, NormalizedField>>,
  strict: StrictMode,
  isPartial: boolean,
  prefix: string,
  issues: ValidationIssue[],
  existingObj?: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  for (const [key, fieldSpec] of Object.entries(fields)) {
    const fieldPath = prefix ? `${prefix}.${key}` : key;
    const hasOwn = Object.prototype.hasOwnProperty.call(input, key);
    const rawVal = input[key];
    const existingFieldVal = existingObj?.[key];

    if (!hasOwn || rawVal === undefined) {
      if (!isPartial) {
        if (fieldSpec.hasDefault) {
          const defVal = cloneDefault(fieldSpec.defaultValue);
          if (defVal !== undefined) {
            const normalizedDef = validateValueAgainstField(
              defVal,
              fieldSpec,
              fieldPath,
              strict,
              false,
              issues,
              existingFieldVal
            );
            assertImmutableUnchanged(
              fieldSpec,
              fieldPath,
              existingObj,
              key,
              normalizedDef,
              true,
              isPartial,
              issues
            );
            out[key] = normalizedDef;
            continue;
          }
        }
        assertImmutableUnchanged(
          fieldSpec,
          fieldPath,
          existingObj,
          key,
          undefined,
          false,
          isPartial,
          issues
        );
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
      if (fieldSpec.nullable) {
        assertImmutableUnchanged(
          fieldSpec,
          fieldPath,
          existingObj,
          key,
          null,
          true,
          isPartial,
          issues
        );
        out[key] = null;
        continue;
      }
      assertImmutableUnchanged(
        fieldSpec,
        fieldPath,
        existingObj,
        key,
        undefined,
        false,
        isPartial,
        issues
      );
      if (fieldSpec.required) {
        issues.push({
          path: fieldPath,
          code: 'required',
          message: `Field "${fieldPath}" cannot be null.`,
        });
      }
      continue;
    }

    const validatedVal = validateValueAgainstField(
      rawVal,
      fieldSpec,
      fieldPath,
      strict,
      isPartial,
      issues,
      existingFieldVal
    );
    assertImmutableUnchanged(
      fieldSpec,
      fieldPath,
      existingObj,
      key,
      validatedVal,
      true,
      isPartial,
      issues
    );
    out[key] = validatedVal;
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

function getNestedValue(doc: Record<string, unknown>, dotPath: string): unknown {
  let cursor: unknown = doc;
  for (const seg of dotPath.split('.')) {
    if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(cursor, seg)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[seg];
  }
  return cursor;
}

function isFieldPresent(val: unknown): boolean {
  if (val === undefined || val === null) return false;
  if (typeof val === 'string') return val.length > 0;
  return true;
}

function compareValues(left: unknown, operator: CompareOperator, right: unknown): boolean {
  if (operator === 'eq') return deepEqualValues(left, right);
  if (operator === 'neq') return !deepEqualValues(left, right);

  let numL: number | null = null;
  let numR: number | null = null;

  if (typeof left === 'number' && typeof right === 'number') {
    numL = left;
    numR = right;
  } else if (typeof left === 'string' && typeof right === 'string') {
    const dL = Date.parse(left);
    const dR = Date.parse(right);
    if (!Number.isNaN(dL) && !Number.isNaN(dR)) {
      numL = dL;
      numR = dR;
    } else {
      const cmp = left < right ? -1 : left > right ? 1 : 0;
      return operator === 'lt'
        ? cmp < 0
        : operator === 'lte'
          ? cmp <= 0
          : operator === 'gte'
            ? cmp >= 0
            : cmp > 0;
    }
  } else {
    return false;
  }

  return operator === 'lt'
    ? numL < numR
    : operator === 'lte'
      ? numL <= numR
      : operator === 'gte'
        ? numL >= numR
        : numL > numR;
}

function evaluateCrossFieldRules(
  rules: readonly CrossFieldRule[],
  doc: Record<string, unknown>,
  issues: ValidationIssue[]
): void {
  for (const rule of rules) {
    if (rule.kind === 'atLeastOneOf') {
      const hasAny = rule.fields.some((f) => isFieldPresent(getNestedValue(doc, f)));
      if (!hasAny) {
        issues.push({
          path: rule.fields[0] ?? '',
          code: 'cross_field_rule',
          message: rule.message ?? `At least one of [${rule.fields.join(', ')}] is required.`,
        });
      }
    } else if (rule.kind === 'mutuallyExclusive') {
      const presentCount = rule.fields.filter((f) => isFieldPresent(getNestedValue(doc, f))).length;
      if (presentCount > 1) {
        issues.push({
          path: rule.fields.find((f) => isFieldPresent(getNestedValue(doc, f))) ?? '',
          code: 'cross_field_rule',
          message: rule.message ?? `Fields [${rule.fields.join(', ')}] are mutually exclusive.`,
        });
      }
    } else if (rule.kind === 'compareFields') {
      const leftVal = getNestedValue(doc, rule.left);
      const rightVal = getNestedValue(doc, rule.right);
      if (
        leftVal === undefined ||
        rightVal === undefined ||
        leftVal === null ||
        rightVal === null
      ) {
        continue;
      }
      if (!compareValues(leftVal, rule.operator, rightVal)) {
        issues.push({
          path: rule.left,
          code: 'cross_field_rule',
          message:
            rule.message ??
            `Cross-field constraint failed: ${rule.left} ${rule.operator} ${rule.right}.`,
        });
      }
    } else if (rule.kind === 'requiredIf') {
      const whenVal = getNestedValue(doc, rule.whenField);
      const conditionMet =
        rule.equals !== undefined
          ? deepEqualValues(whenVal, rule.equals)
          : isFieldPresent(whenVal) === (rule.present ?? true);
      if (conditionMet && !isFieldPresent(getNestedValue(doc, rule.field))) {
        issues.push({
          path: rule.field,
          code: 'cross_field_rule',
          message:
            rule.message ??
            `Field "${rule.field}" is required when "${rule.whenField}" condition matches.`,
        });
      }
    }
  }
}

function runSchemaValidation(
  schema: Schema | undefined,
  cleanUserPayload: Record<string, unknown>,
  isPartial: boolean,
  existingDocument?: Record<string, unknown>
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
    issues,
    existingDocument
  );

  if (!isPartial && schema.rules.length > 0) {
    evaluateCrossFieldRules(schema.rules, validated, issues);
  }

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
    return runSchemaValidation(schema, clean, false, options.existingDocument);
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
    return runSchemaValidation(schema, clean, true, options.existingDocument);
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
