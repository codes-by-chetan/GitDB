import { SchemaValidationError } from './errors.js';
import { RESERVED_DOCUMENT_FIELDS, sanitizePayload, UNSAFE_OBJECT_KEYS } from './guards.js';

export type FieldTypeName = 'string' | 'number' | 'boolean' | 'date' | 'array' | 'object';
export type StrictMode = 'throw' | 'strip' | 'allow';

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
  match?: SerializedRegex | undefined;
  items?: SerializedField | undefined;
  properties?: Record<string, SerializedField> | undefined;
}

export interface SerializedSchema {
  version: 1;
  strict: StrictMode;
  timestamps: boolean;
  fields: Record<string, SerializedField>;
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
  match?: RegExp | undefined;
  items?: NormalizedField | undefined;
  properties?: Record<string, NormalizedField> | undefined;
}

const RESERVED_FIELD_SET = new Set<string>(RESERVED_DOCUMENT_FIELDS);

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

function parseRegexOption(match: RegExp | string | SerializedRegex, path: string): RegExp {
  try {
    if (match instanceof RegExp) {
      return new RegExp(match.source, match.flags);
    }
    if (typeof match === 'string') {
      return new RegExp(match);
    }
    return new RegExp(match.pattern, match.flags);
  } catch {
    throw new SchemaValidationError(`Invalid regular expression at "${path}".`, [
      { path, code: 'invalid_schema_regex', message: 'Invalid match regular expression.' },
    ]);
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
      match: input.match ? parseRegexOption(input.match, path) : undefined,
      items: input.items ? normalizeField(input.items, `${path}[]`) : undefined,
      properties: input.properties ? normalizeFieldMap(input.properties, path) : undefined,
    };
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

  return {
    type,
    required: Boolean(raw['required']),
    hasDefault,
    defaultValue: raw['default'],
    enumValues: Array.isArray(raw['enum']) ? [...(raw['enum'] as readonly unknown[])] : undefined,
    min: typeof raw['min'] === 'number' ? raw['min'] : undefined,
    max: typeof raw['max'] === 'number' ? raw['max'] : undefined,
    minLength: typeof raw['minLength'] === 'number' ? raw['minLength'] : undefined,
    maxLength: typeof raw['maxLength'] === 'number' ? raw['maxLength'] : undefined,
    match: matchRaw ? parseRegexOption(matchRaw, path) : undefined,
    items,
    properties,
  };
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

  constructor(definition: TDefinition, options: SchemaOptions = {}) {
    this.strict = options.strict ?? 'throw';
    this.timestamps = options.timestamps ?? true;
    this.fields = normalizeFieldMap(definition, '');
  }

  /**
   * Serializes this schema into a repository-storable JSON object.
   */
  public toSerializableSchema(): SerializedSchema {
    const serializedFields: Record<string, SerializedField> = {};
    for (const [key, field] of Object.entries(this.fields)) {
      serializedFields[key] = serializeField(field, key);
    }
    return {
      version: 1,
      strict: this.strict,
      timestamps: this.timestamps,
      fields: serializedFields,
    };
  }

  /**
   * Reconstructs a `Schema` instance from a `.gitdb/schemas/<collection>.json` descriptor.
   */
  public static fromJSON(raw: unknown): Schema {
    const clean = sanitizePayload(raw);
    if (clean['version'] !== 1) {
      throw new SchemaValidationError('Unsupported schema format version.', [
        {
          path: 'version',
          code: 'unsupported_schema_version',
          message: 'Only schema version 1 is supported.',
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

    const schema = new Schema({}, { strict, timestamps });
    (schema as { fields: Record<string, NormalizedField> }).fields = normalizedFields;
    return schema;
  }
}
