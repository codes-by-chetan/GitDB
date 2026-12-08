import { SchemaValidationError } from './errors.js';
import { RESERVED_DOCUMENT_FIELDS, sanitizePayload, UNSAFE_OBJECT_KEYS } from './guards.js';
import {
  SchemaHookRegistry,
  type SchemaHookName,
  type SchemaPostHookContext,
  type SchemaPostHookFn,
  type SchemaPreHookContext,
  type SchemaPreHookFn,
} from './hooks.js';
import { validateCollectionName, validateDatabaseName } from './paths.js';

export type FieldTypeName = 'string' | 'number' | 'boolean' | 'date' | 'array' | 'object';
export type StrictMode = 'throw' | 'strip' | 'allow';
export type StringFormat = 'email' | 'url' | 'uuid' | 'objectid' | 'iso-date';
export type CompareOperator = 'lt' | 'lte' | 'eq' | 'gte' | 'gt' | 'neq';
export type IndexDirection = 1 | -1;
export type OnDeletePolicy = 'restrict' | 'cascade' | 'setNull';

export type SchemaRefInput =
  | string
  | {
      database?: string | undefined;
      collection: string;
    };

export interface NormalizedRefTarget {
  database?: string | undefined;
  collection: string;
}

export interface SchemaRelationDefinition {
  fieldPath: string;
  targetDatabase?: string | undefined;
  targetCollection: string;
  isArray: boolean;
  onDelete: OnDeletePolicy;
  nullable: boolean;
  required: boolean;
}

export interface IndexOptionsInput {
  unique?: boolean | undefined;
  sparse?: boolean | undefined;
  caseInsensitive?: boolean | undefined;
  name?: string | undefined;
}

export interface SerializedIndexDefinition {
  name: string;
  fields: Record<string, IndexDirection>;
  unique: boolean;
  sparse: boolean;
  caseInsensitive: boolean;
}

export interface NormalizedIndexDefinition {
  name: string;
  fields: Readonly<Record<string, IndexDirection>>;
  unique: boolean;
  sparse: boolean;
  caseInsensitive: boolean;
}

export type CrossFieldRule =
  | {
      kind: 'atLeastOneOf';
      fields: readonly string[];
      message?: string | undefined;
    }
  | {
      kind: 'mutuallyExclusive';
      fields: readonly string[];
      message?: string | undefined;
    }
  | {
      kind: 'compareFields';
      left: string;
      operator: CompareOperator;
      right: string;
      message?: string | undefined;
    }
  | {
      kind: 'requiredIf';
      field: string;
      whenField: string;
      equals?: unknown;
      present?: boolean | undefined;
      message?: string | undefined;
    };

export type FieldTypeConstructor =
  | StringConstructor
  | NumberConstructor
  | BooleanConstructor
  | DateConstructor
  | ArrayConstructor
  | ObjectConstructor;

export type SchemaTypeInput = FieldTypeName | FieldTypeConstructor;

export interface FieldOptionsInput {
  type: SchemaTypeInput;
  required?: boolean | undefined;
  default?: unknown;
  enum?: readonly unknown[] | undefined;
  min?: number | undefined;
  max?: number | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  minItems?: number | undefined;
  maxItems?: number | undefined;
  trim?: boolean | undefined;
  lowercase?: boolean | undefined;
  uppercase?: boolean | undefined;
  format?: StringFormat | undefined;
  integer?: boolean | undefined;
  immutable?: boolean | undefined;
  nullable?: boolean | undefined;
  additionalProperties?: boolean | undefined;
  unique?: boolean | undefined;
  index?: boolean | undefined;
  sparse?: boolean | undefined;
  caseInsensitive?: boolean | undefined;
  ref?: SchemaRefInput | undefined;
  onDelete?: OnDeletePolicy | undefined;
  match?: RegExp | string | undefined;
  items?: SchemaFieldInput | undefined;
  properties?: Record<string, SchemaFieldInput> | undefined;
}

export type SchemaFieldInput =
  | SchemaTypeInput
  | readonly [SchemaFieldInput]
  | FieldOptionsInput
  | { [key: string]: SchemaFieldInput };

export interface SchemaOptions {
  strict?: StrictMode | undefined;
  timestamps?: boolean | undefined;
  rules?: readonly CrossFieldRule[] | undefined;
  indexes?: readonly SerializedIndexDefinition[] | undefined;
}

export interface SerializedRegex {
  pattern: string;
  flags: string;
}

export interface SerializedField {
  type: FieldTypeName;
  required?: boolean | undefined;
  default?: unknown;
  enum?: readonly unknown[] | undefined;
  min?: number | undefined;
  max?: number | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  minItems?: number | undefined;
  maxItems?: number | undefined;
  trim?: boolean | undefined;
  lowercase?: boolean | undefined;
  uppercase?: boolean | undefined;
  format?: StringFormat | undefined;
  integer?: boolean | undefined;
  immutable?: boolean | undefined;
  nullable?: boolean | undefined;
  additionalProperties?: boolean | undefined;
  unique?: boolean | undefined;
  index?: boolean | undefined;
  sparse?: boolean | undefined;
  caseInsensitive?: boolean | undefined;
  ref?: NormalizedRefTarget | undefined;
  onDelete?: OnDeletePolicy | undefined;
  match?: SerializedRegex | undefined;
  items?: SerializedField | undefined;
  properties?: Record<string, SerializedField> | undefined;
}

export interface SerializedSchema {
  version: 1 | 2;
  strict: StrictMode;
  timestamps: boolean;
  fields: Record<string, SerializedField>;
  rules?: readonly CrossFieldRule[] | undefined;
  indexes?: readonly SerializedIndexDefinition[] | undefined;
}

export interface NormalizedField {
  type: FieldTypeName;
  required: boolean;
  hasDefault: boolean;
  defaultValue: unknown;
  enumValues?: readonly unknown[] | undefined;
  min?: number | undefined;
  max?: number | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  minItems?: number | undefined;
  maxItems?: number | undefined;
  trim?: boolean | undefined;
  lowercase?: boolean | undefined;
  uppercase?: boolean | undefined;
  format?: StringFormat | undefined;
  integer?: boolean | undefined;
  immutable?: boolean | undefined;
  nullable?: boolean | undefined;
  additionalProperties?: boolean | undefined;
  unique?: boolean | undefined;
  index?: boolean | undefined;
  sparse?: boolean | undefined;
  caseInsensitive?: boolean | undefined;
  ref?: NormalizedRefTarget | undefined;
  onDelete?: OnDeletePolicy | undefined;
  match?: RegExp | undefined;
  items?: NormalizedField | undefined;
  properties?: Record<string, NormalizedField> | undefined;
}

const RESERVED_FIELD_SET = new Set<string>(RESERVED_DOCUMENT_FIELDS);
const schemaHookRegistries = new WeakMap<Schema, SchemaHookRegistry>();
const ALLOWED_FORMATS = new Set<StringFormat>(['email', 'url', 'uuid', 'objectid', 'iso-date']);
const ALLOWED_COMPARE_OPS = new Set<CompareOperator>(['lt', 'lte', 'eq', 'gte', 'gt', 'neq']);
const ALLOWED_ON_DELETE_POLICIES = new Set<OnDeletePolicy>(['restrict', 'cascade', 'setNull']);
const MAX_SAFE_REGEX_LENGTH = 512;
const INDEX_NAME_ALLOWED = /^[a-z0-9_-]{1,64}$/;

function resolveTypeName(input: SchemaTypeInput, path: string): FieldTypeName {
  if (typeof input === 'string') {
    if (
      input === 'string' ||
      input === 'number' ||
      input === 'boolean' ||
      input === 'date' ||
      input === 'array' ||
      input === 'object'
    ) {
      return input;
    }
  } else {
    if (input === String) return 'string';
    if (input === Number) return 'number';
    if (input === Boolean) return 'boolean';
    if (input === Date) return 'date';
    if (input === Array) return 'array';
    if (input === Object) return 'object';
  }

  throw new SchemaValidationError(`Unsupported schema field type at "${path}".`, [
    { path, code: 'invalid_schema_type', message: 'Unsupported field type in schema definition.' },
  ]);
}

function isFieldOptionsInput(value: unknown): value is FieldOptionsInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  if (!Object.prototype.hasOwnProperty.call(value, 'type')) {
    return false;
  }
  const typeProp = (value as { type: unknown }).type;
  return (
    typeof typeProp === 'string' ||
    typeProp === String ||
    typeProp === Number ||
    typeProp === Boolean ||
    typeProp === Date ||
    typeProp === Array ||
    typeProp === Object
  );
}

function isTypeConstructorOrString(value: unknown): value is SchemaTypeInput {
  return (
    typeof value === 'string' ||
    value === String ||
    value === Number ||
    value === Boolean ||
    value === Date ||
    value === Array ||
    value === Object
  );
}

function assertSafeRegexPattern(pattern: string, path: string): void {
  if (pattern.length > MAX_SAFE_REGEX_LENGTH) {
    throw new SchemaValidationError(
      `Regex pattern at "${path}" exceeds maximum length of ${MAX_SAFE_REGEX_LENGTH}.`,
      [
        {
          path,
          code: 'invalid_schema_regex',
          message: `Match regex exceeds ${MAX_SAFE_REGEX_LENGTH} character safety limit.`,
        },
      ]
    );
  }
  // Reject obvious nested quantifiers such as `(a+)+`, `(.*)+`, `([a-z]+)*`, `(a+){2,}`
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) {
    throw new SchemaValidationError(
      `Unsafe catastrophic-backtracking regex pattern disallowed at "${path}".`,
      [
        {
          path,
          code: 'invalid_schema_regex',
          message: 'Nested quantifier regex patterns are disallowed for ReDoS safety.',
        },
      ]
    );
  }
}

function parseRegexOption(match: RegExp | string | SerializedRegex, path: string): RegExp {
  try {
    let re: RegExp;
    if (match instanceof RegExp) {
      re = new RegExp(match.source, match.flags);
    } else if (typeof match === 'string') {
      re = new RegExp(match);
    } else {
      re = new RegExp(match.pattern, match.flags);
    }
    assertSafeRegexPattern(re.source, path);
    return re;
  } catch (err) {
    if (err instanceof SchemaValidationError) {
      throw err;
    }
    throw new SchemaValidationError(`Invalid regular expression at "${path}".`, [
      { path, code: 'invalid_schema_regex', message: 'Invalid match regular expression.' },
    ]);
  }
}

function parseRefOption(rawRef: unknown, path: string): NormalizedRefTarget {
  if (typeof rawRef === 'string') {
    return {
      collection: validateCollectionName(rawRef.trim()),
    };
  }
  if (typeof rawRef === 'object' && rawRef !== null && !Array.isArray(rawRef)) {
    const rec = rawRef as Record<string, unknown>;
    const collection = validateCollectionName(
      typeof rec['collection'] === 'string' ? rec['collection'].trim() : rec['collection']
    );
    const database =
      rec['database'] !== undefined && rec['database'] !== null
        ? validateDatabaseName(
            typeof rec['database'] === 'string' ? rec['database'].trim() : rec['database']
          )
        : undefined;
    return {
      collection,
      ...(database !== undefined ? { database } : {}),
    };
  }
  throw new SchemaValidationError(`Invalid ref declaration at "${path}".`, [
    {
      path,
      code: 'invalid_schema_ref',
      message: 'ref must be a collection name string or { collection, database? }.',
    },
  ]);
}

function parseOnDeleteOption(rawPolicy: unknown, path: string): OnDeletePolicy {
  if (
    typeof rawPolicy !== 'string' ||
    !ALLOWED_ON_DELETE_POLICIES.has(rawPolicy as OnDeletePolicy)
  ) {
    throw new SchemaValidationError(
      `Unsupported onDelete policy "${String(rawPolicy)}" at "${path}".`,
      [
        {
          path,
          code: 'invalid_schema_ref',
          message: 'onDelete must be "restrict", "cascade", or "setNull".',
        },
      ]
    );
  }
  return rawPolicy as OnDeletePolicy;
}

function validateFieldConstraintCombinations(field: NormalizedField, path: string): void {
  if (field.lowercase && field.uppercase) {
    throw new SchemaValidationError(
      `Field "${path}" cannot enable both lowercase and uppercase normalization.`,
      [
        {
          path,
          code: 'invalid_schema_field',
          message: 'lowercase and uppercase options are mutually exclusive.',
        },
      ]
    );
  }
  if (field.format !== undefined && !ALLOWED_FORMATS.has(field.format)) {
    throw new SchemaValidationError(`Unsupported format "${String(field.format)}" at "${path}".`, [
      {
        path,
        code: 'invalid_schema_format',
        message: 'Unsupported string format validator.',
      },
    ]);
  }
  const isArrayItem = path.endsWith('[]');
  if (field.ref !== undefined) {
    if (field.type !== 'string') {
      throw new SchemaValidationError(
        `Reference field "${path}" must have type String / "string" (got "${field.type}").`,
        [
          {
            path,
            code: 'invalid_schema_ref',
            message: 'Foreign-key ref fields must use string ObjectId values.',
          },
        ]
      );
    }
    if (field.format !== undefined && field.format !== 'objectid') {
      throw new SchemaValidationError(
        `Reference field "${path}" cannot use incompatible format "${field.format}".`,
        [
          {
            path,
            code: 'invalid_schema_ref',
            message: 'Reference fields enforce objectid format.',
          },
        ]
      );
    }
    if (!isArrayItem && field.onDelete === 'setNull' && field.required && !field.nullable) {
      throw new SchemaValidationError(
        `Field "${path}" declares onDelete: "setNull" with required: true without nullable: true.`,
        [
          {
            path,
            code: 'invalid_schema_ref',
            message: 'onDelete: "setNull" on a required single ref requires nullable: true.',
          },
        ]
      );
    }
  } else if (field.onDelete !== undefined) {
    const hasArrayItemRef = field.type === 'array' && field.items?.ref !== undefined;
    if (!hasArrayItemRef) {
      throw new SchemaValidationError(`Field "${path}" declares onDelete without a ref target.`, [
        {
          path,
          code: 'invalid_schema_ref',
          message: 'onDelete can only be configured alongside a ref declaration.',
        },
      ]);
    }
  }
}

function normalizeField(input: SchemaFieldInput, path: string): NormalizedField {
  if (isTypeConstructorOrString(input)) {
    return {
      type: resolveTypeName(input, path),
      required: false,
      hasDefault: false,
      defaultValue: undefined,
    };
  }

  if (Array.isArray(input)) {
    if (input.length !== 1) {
      throw new SchemaValidationError(`Array schema shorthand at "${path}" must have 1 item.`, [
        { path, code: 'invalid_schema_array', message: 'Expected single-element array shorthand.' },
      ]);
    }
    const itemDef = input[0] as SchemaFieldInput;
    return {
      type: 'array',
      required: false,
      hasDefault: false,
      defaultValue: undefined,
      items: normalizeField(itemDef, `${path}[]`),
    };
  }

  if (isFieldOptionsInput(input)) {
    const type = resolveTypeName(input.type, path);
    const hasDefault = Object.prototype.hasOwnProperty.call(input, 'default');
    const normalized: NormalizedField = {
      type,
      required: Boolean(input.required),
      hasDefault,
      defaultValue: input.default,
      enumValues: input.enum ? [...input.enum] : undefined,
      min: input.min,
      max: input.max,
      minLength: input.minLength,
      maxLength: input.maxLength,
      minItems: input.minItems,
      maxItems: input.maxItems,
      trim: input.trim ? true : undefined,
      lowercase: input.lowercase ? true : undefined,
      uppercase: input.uppercase ? true : undefined,
      format: input.format,
      integer: input.integer ? true : undefined,
      immutable: input.immutable ? true : undefined,
      nullable: input.nullable ? true : undefined,
      additionalProperties:
        typeof input.additionalProperties === 'boolean' ? input.additionalProperties : undefined,
      unique: input.unique ? true : undefined,
      index: input.index ? true : undefined,
      sparse: input.sparse ? true : undefined,
      caseInsensitive: input.caseInsensitive ? true : undefined,
      ref: input.ref !== undefined ? parseRefOption(input.ref, path) : undefined,
      onDelete:
        input.onDelete !== undefined ? parseOnDeleteOption(input.onDelete, path) : undefined,
      match: input.match ? parseRegexOption(input.match, path) : undefined,
      items: input.items ? normalizeField(input.items, `${path}[]`) : undefined,
      properties: input.properties ? normalizeFieldMap(input.properties, path) : undefined,
    };
    validateFieldConstraintCombinations(normalized, path);
    return normalized;
  }

  if (typeof input === 'object' && input !== null) {
    return {
      type: 'object',
      required: false,
      hasDefault: false,
      defaultValue: undefined,
      properties: normalizeFieldMap(input as Record<string, SchemaFieldInput>, path),
    };
  }

  throw new SchemaValidationError(`Invalid schema field definition at "${path}".`, [
    { path, code: 'invalid_schema_field', message: 'Invalid field schema definition.' },
  ]);
}

function normalizeFieldMap(
  definition: Record<string, SchemaFieldInput>,
  parentPath: string
): Record<string, NormalizedField> {
  const result: Record<string, NormalizedField> = {};
  for (const key of Object.getOwnPropertyNames(definition)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) {
      throw new SchemaValidationError(`Unsafe key "${key}" in schema definition.`, [
        { path: key, code: 'unsafe_key', message: `Unsafe schema field "${key}" is disallowed.` },
      ]);
    }
    if (!parentPath && RESERVED_FIELD_SET.has(key)) {
      throw new SchemaValidationError(`Reserved engine field "${key}" cannot be redefined.`, [
        {
          path: key,
          code: 'reserved_field',
          message: `Engine-managed field "${key}" cannot be declared in schema.`,
        },
      ]);
    }
    const fieldPath = parentPath ? `${parentPath}.${key}` : key;
    const fieldDef = definition[key];
    if (fieldDef !== undefined) {
      result[key] = normalizeField(fieldDef, fieldPath);
    }
  }
  return result;
}

function validateRulePath(fieldPath: unknown, ruleIdx: number): string {
  if (typeof fieldPath !== 'string' || !fieldPath.trim()) {
    throw new SchemaValidationError(`Invalid field path in schema rule [${ruleIdx}].`, [
      {
        path: `rules[${ruleIdx}]`,
        code: 'invalid_schema_rule',
        message: 'Rule field reference must be a non-empty string.',
      },
    ]);
  }
  const clean = fieldPath.trim();
  for (const seg of clean.split('.')) {
    if (!seg || UNSAFE_OBJECT_KEYS.has(seg)) {
      throw new SchemaValidationError(`Unsafe rule field path "${clean}" at rules[${ruleIdx}].`);
    }
  }
  return clean;
}

function normalizeRules(rawRules: unknown): readonly CrossFieldRule[] {
  if (rawRules === undefined) return [];
  if (!Array.isArray(rawRules)) {
    throw new SchemaValidationError('Schema rules must be an array.');
  }
  const out: CrossFieldRule[] = [];
  for (let i = 0; i < rawRules.length; i++) {
    const raw: unknown = rawRules[i];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new SchemaValidationError(`Invalid rule entry at rules[${i}].`);
    }
    const rec = raw as Record<string, unknown>;
    const kind = rec['kind'];
    const msg =
      typeof rec['message'] === 'string' && rec['message'].trim() ? rec['message'] : undefined;

    if (kind === 'atLeastOneOf' || kind === 'mutuallyExclusive') {
      if (!Array.isArray(rec['fields']) || rec['fields'].length < 2) {
        throw new SchemaValidationError(
          `Schema rule "${kind}" at rules[${i}] must specify at least 2 fields.`
        );
      }
      const fields = (rec['fields'] as unknown[]).map((f) => validateRulePath(f, i));
      out.push({
        kind,
        fields,
        ...(msg !== undefined ? { message: msg } : {}),
      });
    } else if (kind === 'compareFields') {
      const left = validateRulePath(rec['left'], i);
      const right = validateRulePath(rec['right'], i);
      const operator = rec['operator'];
      if (typeof operator !== 'string' || !ALLOWED_COMPARE_OPS.has(operator as CompareOperator)) {
        throw new SchemaValidationError(`Unsupported compareFields operator at rules[${i}].`);
      }
      out.push({
        kind: 'compareFields',
        left,
        operator: operator as CompareOperator,
        right,
        ...(msg !== undefined ? { message: msg } : {}),
      });
    } else if (kind === 'requiredIf') {
      const field = validateRulePath(rec['field'], i);
      const whenField = validateRulePath(rec['whenField'], i);
      const hasEquals = Object.prototype.hasOwnProperty.call(rec, 'equals');
      out.push({
        kind: 'requiredIf',
        field,
        whenField,
        ...(hasEquals ? { equals: rec['equals'] } : {}),
        ...(typeof rec['present'] === 'boolean' ? { present: rec['present'] } : {}),
        ...(msg !== undefined ? { message: msg } : {}),
      });
    } else {
      throw new SchemaValidationError(`Unsupported cross-field rule kind "${String(kind)}".`, [
        {
          path: `rules[${i}]`,
          code: 'invalid_schema_rule',
          message: 'Unsupported declarative cross-field rule kind.',
        },
      ]);
    }
  }
  return out;
}

function usesV2FieldFeatures(field: NormalizedField): boolean {
  if (
    field.minItems !== undefined ||
    field.maxItems !== undefined ||
    field.trim ||
    field.lowercase ||
    field.uppercase ||
    field.format !== undefined ||
    field.integer ||
    field.immutable ||
    field.nullable ||
    field.additionalProperties !== undefined ||
    field.unique ||
    field.index ||
    field.sparse ||
    field.caseInsensitive ||
    field.ref !== undefined ||
    field.onDelete !== undefined
  ) {
    return true;
  }
  if (field.items && usesV2FieldFeatures(field.items)) {
    return true;
  }
  if (field.properties) {
    for (const child of Object.values(field.properties)) {
      if (usesV2FieldFeatures(child)) return true;
    }
  }
  return false;
}

function serializeField(field: NormalizedField, path: string): SerializedField {
  if (field.hasDefault && typeof field.defaultValue === 'function') {
    throw new SchemaValidationError(
      `Function defaults at "${path}" cannot be serialized for server schema persistence.`,
      [
        {
          path,
          code: 'non_serializable_default',
          message: 'Use static JSON defaults in schemas persisted to the repository.',
        },
      ]
    );
  }

  const out: SerializedField = { type: field.type };
  if (field.required) out.required = true;
  if (field.hasDefault) out.default = field.defaultValue;
  if (field.enumValues) out.enum = [...field.enumValues];
  if (field.min !== undefined) out.min = field.min;
  if (field.max !== undefined) out.max = field.max;
  if (field.minLength !== undefined) out.minLength = field.minLength;
  if (field.maxLength !== undefined) out.maxLength = field.maxLength;
  if (field.minItems !== undefined) out.minItems = field.minItems;
  if (field.maxItems !== undefined) out.maxItems = field.maxItems;
  if (field.trim) out.trim = true;
  if (field.lowercase) out.lowercase = true;
  if (field.uppercase) out.uppercase = true;
  if (field.format !== undefined) out.format = field.format;
  if (field.integer) out.integer = true;
  if (field.immutable) out.immutable = true;
  if (field.nullable) out.nullable = true;
  if (field.additionalProperties !== undefined) {
    out.additionalProperties = field.additionalProperties;
  }
  if (field.unique) out.unique = true;
  if (field.index) out.index = true;
  if (field.sparse) out.sparse = true;
  if (field.caseInsensitive) out.caseInsensitive = true;
  if (field.ref) {
    out.ref = {
      collection: field.ref.collection,
      ...(field.ref.database !== undefined ? { database: field.ref.database } : {}),
    };
  }
  if (field.onDelete !== undefined) out.onDelete = field.onDelete;
  if (field.match) out.match = { pattern: field.match.source, flags: field.match.flags };
  if (field.items) out.items = serializeField(field.items, `${path}[]`);
  if (field.properties) {
    out.properties = {};
    for (const [key, prop] of Object.entries(field.properties)) {
      out.properties[key] = serializeField(prop, `${path}.${key}`);
    }
  }
  return out;
}

function deserializeField(raw: Record<string, unknown>, path: string): NormalizedField {
  const type = resolveTypeName(raw['type'] as SchemaTypeInput, path);
  const hasDefault = Object.prototype.hasOwnProperty.call(raw, 'default');
  const matchRaw = raw['match'] as SerializedRegex | string | undefined;

  let properties: Record<string, NormalizedField> | undefined;
  if (raw['properties'] !== undefined) {
    if (
      typeof raw['properties'] !== 'object' ||
      raw['properties'] === null ||
      Array.isArray(raw['properties'])
    ) {
      throw new SchemaValidationError(`Invalid properties map at "${path}".`);
    }
    properties = {};
    for (const [key, child] of Object.entries(raw['properties'] as Record<string, unknown>)) {
      if (typeof child !== 'object' || child === null || Array.isArray(child)) {
        throw new SchemaValidationError(`Invalid serialized field at "${path}.${key}".`);
      }
      properties[key] = deserializeField(child as Record<string, unknown>, `${path}.${key}`);
    }
  }

  let items: NormalizedField | undefined;
  if (raw['items'] !== undefined) {
    if (typeof raw['items'] !== 'object' || raw['items'] === null || Array.isArray(raw['items'])) {
      throw new SchemaValidationError(`Invalid array items spec at "${path}".`);
    }
    items = deserializeField(raw['items'] as Record<string, unknown>, `${path}[]`);
  }

  const normalized: NormalizedField = {
    type,
    required: Boolean(raw['required']),
    hasDefault,
    defaultValue: raw['default'],
    enumValues: Array.isArray(raw['enum']) ? [...(raw['enum'] as readonly unknown[])] : undefined,
    min: typeof raw['min'] === 'number' ? raw['min'] : undefined,
    max: typeof raw['max'] === 'number' ? raw['max'] : undefined,
    minLength: typeof raw['minLength'] === 'number' ? raw['minLength'] : undefined,
    maxLength: typeof raw['maxLength'] === 'number' ? raw['maxLength'] : undefined,
    minItems: typeof raw['minItems'] === 'number' ? raw['minItems'] : undefined,
    maxItems: typeof raw['maxItems'] === 'number' ? raw['maxItems'] : undefined,
    trim: raw['trim'] === true ? true : undefined,
    lowercase: raw['lowercase'] === true ? true : undefined,
    uppercase: raw['uppercase'] === true ? true : undefined,
    format: typeof raw['format'] === 'string' ? (raw['format'] as StringFormat) : undefined,
    integer: raw['integer'] === true ? true : undefined,
    immutable: raw['immutable'] === true ? true : undefined,
    nullable: raw['nullable'] === true ? true : undefined,
    additionalProperties:
      typeof raw['additionalProperties'] === 'boolean' ? raw['additionalProperties'] : undefined,
    unique: raw['unique'] === true ? true : undefined,
    index: raw['index'] === true ? true : undefined,
    sparse: raw['sparse'] === true ? true : undefined,
    caseInsensitive: raw['caseInsensitive'] === true ? true : undefined,
    ref: raw['ref'] !== undefined ? parseRefOption(raw['ref'], path) : undefined,
    onDelete:
      raw['onDelete'] !== undefined ? parseOnDeleteOption(raw['onDelete'], path) : undefined,
    match: matchRaw ? parseRegexOption(matchRaw, path) : undefined,
    items,
    properties,
  };
  validateFieldConstraintCombinations(normalized, path);
  return normalized;
}

function resolveFieldByDotPath(
  fieldsMap: Readonly<Record<string, NormalizedField>>,
  dotPath: string
): NormalizedField | undefined {
  const segments = dotPath.split('.');
  let currentMap: Readonly<Record<string, NormalizedField>> | undefined = fieldsMap;
  let found: NormalizedField | undefined;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (!currentMap) return undefined;
    found = currentMap[seg];
    if (!found) return undefined;
    currentMap = found.properties;
  }
  return found;
}

function buildAutoIndexName(fields: Readonly<Record<string, IndexDirection>>): string {
  const parts = Object.entries(fields).map(([fieldPath, dir]) => {
    const clean = fieldPath.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
    return `${clean}_${dir === -1 ? 'desc' : '1'}`;
  });
  const combined = parts.join('_').replace(/^_+|_+$/g, '');
  return (combined || 'idx').slice(0, 64);
}

function normalizeAndValidateIndex(
  fields: Record<string, IndexDirection>,
  options: IndexOptionsInput,
  schemaFields: Readonly<Record<string, NormalizedField>>,
  strict: StrictMode
): NormalizedIndexDefinition {
  const entries = Object.entries(fields);
  if (entries.length === 0) {
    throw new SchemaValidationError('Schema index must specify at least one field.', [
      { path: 'indexes', code: 'invalid_schema_index', message: 'Index fields cannot be empty.' },
    ]);
  }

  const normalizedFields: Record<string, IndexDirection> = {};
  for (const [rawKey, dir] of entries) {
    const fieldPath = rawKey.trim();
    if (!fieldPath || UNSAFE_OBJECT_KEYS.has(fieldPath)) {
      throw new SchemaValidationError(`Invalid index field "${rawKey}".`, [
        { path: rawKey, code: 'invalid_schema_index', message: 'Invalid field path in index.' },
      ]);
    }
    if (fieldPath === '_id' || fieldPath.startsWith('_id.')) {
      throw new SchemaValidationError('Cannot declare duplicate index on reserved "_id" field.', [
        { path: '_id', code: 'invalid_schema_index', message: '_id is inherently indexed.' },
      ]);
    }
    if (dir !== 1 && dir !== -1) {
      throw new SchemaValidationError(`Index direction for "${fieldPath}" must be 1 or -1.`, [
        {
          path: fieldPath,
          code: 'invalid_schema_index',
          message: 'Index direction must be 1 or -1.',
        },
      ]);
    }

    const fieldDef = resolveFieldByDotPath(schemaFields, fieldPath);
    if (!fieldDef && strict !== 'allow') {
      throw new SchemaValidationError(
        `Cannot index unknown field "${fieldPath}" under strict schema mode.`,
        [
          {
            path: fieldPath,
            code: 'invalid_schema_index',
            message: `Unknown index field "${fieldPath}" is not declared in schema.`,
          },
        ]
      );
    }
    if (fieldDef && (fieldDef.type === 'array' || fieldDef.type === 'object')) {
      throw new SchemaValidationError(
        `Cannot index non-scalar field "${fieldPath}" of type "${fieldDef.type}".`,
        [
          {
            path: fieldPath,
            code: 'invalid_schema_index',
            message: `Index field "${fieldPath}" must be scalar, not ${fieldDef.type}.`,
          },
        ]
      );
    }
    normalizedFields[fieldPath] = dir;
  }

  const name = (options.name ?? buildAutoIndexName(normalizedFields)).trim();
  if (!INDEX_NAME_ALLOWED.test(name)) {
    throw new SchemaValidationError(
      `Invalid index name "${name}". Index names must match /^[a-z0-9_-]{1,64}$/.`,
      [
        {
          path: 'indexes',
          code: 'invalid_schema_index',
          message: 'Index name must match /^[a-z0-9_-]{1,64}$/.',
        },
      ]
    );
  }

  return {
    name,
    fields: normalizedFields,
    unique: Boolean(options.unique),
    sparse: Boolean(options.sparse),
    caseInsensitive: Boolean(options.caseInsensitive),
  };
}

function collectFieldLevelIndexes(
  fieldsMap: Readonly<Record<string, NormalizedField>>,
  prefix: string,
  strict: StrictMode,
  rootFields: Readonly<Record<string, NormalizedField>>,
  out: NormalizedIndexDefinition[]
): void {
  for (const [key, field] of Object.entries(fieldsMap)) {
    const fullPath = prefix ? `${prefix}.${key}` : key;
    if (field.unique || field.index) {
      out.push(
        normalizeAndValidateIndex(
          { [fullPath]: 1 },
          {
            unique: Boolean(field.unique),
            sparse: Boolean(field.sparse),
            caseInsensitive: Boolean(field.caseInsensitive),
          },
          rootFields,
          strict
        )
      );
    }
    if (field.properties) {
      collectFieldLevelIndexes(field.properties, fullPath, strict, rootFields, out);
    }
  }
}

/**
 * Mongoose-inspired schema definition supporting JSON serialization for `.gitdb/schemas/<collection>.json`.
 */
export class Schema<
  TDefinition extends Record<string, SchemaFieldInput> = Record<string, SchemaFieldInput>,
> {
  public readonly strict: StrictMode;
  public readonly timestamps: boolean;
  public readonly fields: Readonly<Record<string, NormalizedField>>;
  public readonly rules: readonly CrossFieldRule[];
  private readonly indexList: NormalizedIndexDefinition[] = [];

  constructor(definition: TDefinition, options: SchemaOptions = {}) {
    this.strict = options.strict ?? 'throw';
    this.timestamps = options.timestamps ?? true;
    this.fields = normalizeFieldMap(definition, '');
    this.rules = normalizeRules(options.rules);
    schemaHookRegistries.set(this, new SchemaHookRegistry());

    const fieldIndexes: NormalizedIndexDefinition[] = [];
    collectFieldLevelIndexes(this.fields, '', this.strict, this.fields, fieldIndexes);
    for (const idx of fieldIndexes) {
      this.registerNormalizedIndex(idx);
    }
    if (options.indexes) {
      for (const idx of options.indexes) {
        this.index(idx.fields, {
          name: idx.name,
          unique: idx.unique,
          sparse: idx.sparse,
          caseInsensitive: idx.caseInsensitive,
        });
      }
    }
  }

  public get indexes(): readonly NormalizedIndexDefinition[] {
    return this.indexList;
  }

  public getUniqueIndexes(): NormalizedIndexDefinition[] {
    return this.indexList.filter((idx) => idx.unique);
  }

  public getSecondaryIndexes(): NormalizedIndexDefinition[] {
    return this.indexList.filter((idx) => !idx.unique);
  }

  public getRelations(): SchemaRelationDefinition[] {
    const relations: SchemaRelationDefinition[] = [];
    const visit = (fieldsMap: Readonly<Record<string, NormalizedField>>, prefix: string): void => {
      for (const [key, field] of Object.entries(fieldsMap)) {
        const fieldPath = prefix ? `${prefix}.${key}` : key;
        if (field.ref) {
          relations.push({
            fieldPath,
            ...(field.ref.database !== undefined ? { targetDatabase: field.ref.database } : {}),
            targetCollection: field.ref.collection,
            isArray: false,
            onDelete: field.onDelete ?? 'restrict',
            nullable: Boolean(field.nullable),
            required: Boolean(field.required),
          });
        } else if (field.type === 'array' && field.items?.ref) {
          const itemRef = field.items.ref;
          relations.push({
            fieldPath,
            ...(itemRef.database !== undefined ? { targetDatabase: itemRef.database } : {}),
            targetCollection: itemRef.collection,
            isArray: true,
            onDelete: field.onDelete ?? field.items.onDelete ?? 'restrict',
            nullable: Boolean(field.nullable),
            required: Boolean(field.required),
          });
        }
        if (field.properties) {
          visit(field.properties, fieldPath);
        }
      }
    };
    visit(this.fields, '');
    return relations;
  }

  private registerNormalizedIndex(idx: NormalizedIndexDefinition): void {
    const existingIdx = this.indexList.findIndex((item) => item.name === idx.name);
    if (existingIdx >= 0) {
      this.indexList[existingIdx] = idx;
    } else {
      this.indexList.push(idx);
    }
  }

  public index(fields: Record<string, IndexDirection>, options: IndexOptionsInput = {}): this {
    const normalized = normalizeAndValidateIndex(fields, options, this.fields, this.strict);
    this.registerNormalizedIndex(normalized);
    return this;
  }

  public pre(hook: SchemaHookName, fn: SchemaPreHookFn): this {
    this.getHookRegistry().addPre(hook, fn);
    return this;
  }

  public post<TResult = unknown>(hook: SchemaHookName, fn: SchemaPostHookFn<TResult>): this {
    this.getHookRegistry().addPost(hook, fn);
    return this;
  }

  public getHookRegistry(): SchemaHookRegistry {
    let reg = schemaHookRegistries.get(this);
    if (!reg) {
      reg = new SchemaHookRegistry();
      schemaHookRegistries.set(this, reg);
    }
    return reg;
  }

  public async runPreHooks(hook: SchemaHookName, ctx: SchemaPreHookContext): Promise<void> {
    await this.getHookRegistry().runPre(hook, ctx);
  }

  public async runPostHooks<TResult = unknown>(
    hook: SchemaHookName,
    ctx: SchemaPostHookContext<TResult>
  ): Promise<void> {
    await this.getHookRegistry().runPost(hook, ctx);
  }

  /**
   * Serializes this schema into a repository-storable JSON object (`version: 1` or `2`).
   */
  public toSerializableSchema(): SerializedSchema {
    const serializedFields: Record<string, SerializedField> = {};
    let needsV2 = this.rules.length > 0 || this.indexList.length > 0;
    for (const [key, field] of Object.entries(this.fields)) {
      if (!needsV2 && usesV2FieldFeatures(field)) {
        needsV2 = true;
      }
      serializedFields[key] = serializeField(field, key);
    }
    return {
      version: needsV2 ? 2 : 1,
      strict: this.strict,
      timestamps: this.timestamps,
      fields: serializedFields,
      ...(this.rules.length > 0 ? { rules: structuredClone(this.rules) } : {}),
      ...(this.indexList.length > 0
        ? {
            indexes: this.indexList.map((idx) => ({
              name: idx.name,
              fields: { ...idx.fields },
              unique: idx.unique,
              sparse: idx.sparse,
              caseInsensitive: idx.caseInsensitive,
            })),
          }
        : {}),
    };
  }

  /**
   * Reconstructs a `Schema` instance from a `.gitdb/schemas/<collection>.json` descriptor.
   */
  public static fromJSON(raw: unknown): Schema {
    const clean = sanitizePayload(raw);
    if (clean['version'] !== 1 && clean['version'] !== 2) {
      throw new SchemaValidationError('Unsupported schema format version.', [
        {
          path: 'version',
          code: 'unsupported_schema_version',
          message: 'Only schema version 1 and 2 are supported.',
        },
      ]);
    }

    const strict = clean['strict'];
    if (strict !== 'throw' && strict !== 'strip' && strict !== 'allow') {
      throw new SchemaValidationError('Invalid strict mode in serialized schema.');
    }

    const timestamps = typeof clean['timestamps'] === 'boolean' ? clean['timestamps'] : true;
    const rawFields = clean['fields'];
    if (typeof rawFields !== 'object' || rawFields === null || Array.isArray(rawFields)) {
      throw new SchemaValidationError('Serialized schema must include a fields object.');
    }

    const normalizedFields: Record<string, NormalizedField> = {};
    for (const [key, val] of Object.entries(rawFields as Record<string, unknown>)) {
      if (RESERVED_FIELD_SET.has(key)) {
        throw new SchemaValidationError(`Reserved field "${key}" disallowed in schema.`);
      }
      if (typeof val !== 'object' || val === null || Array.isArray(val)) {
        throw new SchemaValidationError(`Invalid field descriptor for "${key}".`);
      }
      normalizedFields[key] = deserializeField(val as Record<string, unknown>, key);
    }

    const rules = normalizeRules(clean['rules']);
    const schema = new Schema({}, { strict, timestamps, rules });
    (schema as { fields: Record<string, NormalizedField> }).fields = normalizedFields;

    const fieldIndexes: NormalizedIndexDefinition[] = [];
    collectFieldLevelIndexes(normalizedFields, '', strict, normalizedFields, fieldIndexes);
    for (const idx of fieldIndexes) {
      schema.registerNormalizedIndex(idx);
    }

    if (clean['indexes'] !== undefined) {
      if (!Array.isArray(clean['indexes'])) {
        throw new SchemaValidationError('Serialized schema indexes field must be an array.');
      }
      for (let i = 0; i < clean['indexes'].length; i++) {
        const rawIdx: unknown = clean['indexes'][i];
        if (typeof rawIdx !== 'object' || rawIdx === null || Array.isArray(rawIdx)) {
          throw new SchemaValidationError(`Invalid index descriptor at indexes[${i}].`);
        }
        const rec = rawIdx as Record<string, unknown>;
        if (
          typeof rec['fields'] !== 'object' ||
          rec['fields'] === null ||
          Array.isArray(rec['fields'])
        ) {
          throw new SchemaValidationError(`Missing fields map in indexes[${i}].`);
        }
        schema.index(rec['fields'] as Record<string, IndexDirection>, {
          ...(typeof rec['name'] === 'string' ? { name: rec['name'] } : {}),
          unique: Boolean(rec['unique']),
          sparse: Boolean(rec['sparse']),
          caseInsensitive: Boolean(rec['caseInsensitive']),
        });
      }
    }

    return schema;
  }
}
