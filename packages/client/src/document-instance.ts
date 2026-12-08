import {
  assertValidationPassed,
  assertValidObjectId,
  SchemaValidationError,
  UNSAFE_OBJECT_KEYS,
  validateCreate,
  validateReplace,
} from '@gitdb/schema';
import { GitDBPreconditionError, GitDBValidationError } from './errors.js';
import type { DocumentRecord, Model, SystemDocumentFields } from './model.js';

const PROTECTED_SYSTEM_FIELDS = new Set(['_id', 'createdAt', 'updatedAt']);

const RESERVED_INSTANCE_PROPERTIES = new Set([
  'isNew',
  'revision',
  'path',
  'commitSha',
  'document',
  '_id',
  'markModified',
  'isModified',
  'modifiedPaths',
  'get',
  'set',
  'unset',
  'validate',
  'save',
  'deleteOne',
  'toObject',
  'toJSON',
  'toRecord',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === null || proto === Object.prototype;
}

function isDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!isDeepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!isDeepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

function assertSafePath(rawPath: string): string[] {
  const clean = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!clean) {
    throw new GitDBValidationError('Document field path must be a non-empty string.');
  }
  const segments = clean.split('.');
  for (const segment of segments) {
    if (!segment || UNSAFE_OBJECT_KEYS.has(segment)) {
      throw new GitDBValidationError(`Unsafe document field path "${rawPath}".`);
    }
  }
  if (PROTECTED_SYSTEM_FIELDS.has(segments[0]!)) {
    throw new GitDBValidationError(
      `Cannot directly mutate protected system field "${segments[0]}".`
    );
  }
  return segments;
}

function stripSystemFields(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(doc)) {
    if (!PROTECTED_SYSTEM_FIELDS.has(key) && !UNSAFE_OBJECT_KEYS.has(key)) {
      out[key] = structuredClone(val);
    }
  }
  return out;
}

function wrapValidationErr(err: unknown): never {
  if (err instanceof SchemaValidationError) {
    throw new GitDBValidationError(err.message, err.issues);
  }
  throw err;
}

export interface DocumentSaveOptions {
  validateBeforeSend?: boolean | undefined;
  revision?: string | undefined;
  signal?: AbortSignal | undefined;
}

export type HydratedDocument<TDocument extends Record<string, unknown>> =
  DocumentInstance<TDocument> & Omit<TDocument, keyof DocumentInstance<TDocument>>;

/**
 * Mongoose-style stateful document wrapper tracking dirty paths, executing `pre`/`post`
 * validate/save/delete hooks, and persisting creates or optimistic-revision updates via its parent `Model`.
 */
export class DocumentInstance<TDocument extends Record<string, unknown> = Record<string, unknown>> {
  private readonly model: Model<TDocument>;
  private data: Record<string, unknown>;
  private snapshot: Record<string, unknown>;
  private readonly dirtyFields = new Set<string>();
  public isNew: boolean;
  public revision: string | undefined;
  public path: string | undefined;
  public commitSha: string | undefined;

  constructor(
    model: Model<TDocument>,
    initialData: Partial<TDocument> | Record<string, unknown> = {},
    meta: {
      isNew?: boolean | undefined;
      revision?: string | undefined;
      path?: string | undefined;
      commitSha?: string | undefined;
    } = {}
  ) {
    if (!isPlainRecord(initialData)) {
      throw new GitDBValidationError('Document constructor expects a plain JSON object.');
    }
    this.model = model;
    this.isNew = meta.isNew ?? true;
    this.revision = meta.revision;
    this.path = meta.path;
    this.commitSha = meta.commitSha;
    this.data = this.isNew ? stripSystemFields(initialData) : structuredClone(initialData);
    this.snapshot = this.isNew ? {} : structuredClone(this.data);
  }

  public get _id(): string | undefined {
    const id = this.data['_id'];
    return typeof id === 'string' ? id : undefined;
  }

  public get document(): TDocument & SystemDocumentFields {
    return this.data as TDocument & SystemDocumentFields;
  }

  public markModified(fieldPath: string): this {
    const segments = assertSafePath(fieldPath);
    this.dirtyFields.add(segments.join('.'));
    return this;
  }

  public isModified(fieldPath?: string): boolean {
    if (this.isNew) {
      if (!fieldPath) return true;
      const clean = fieldPath.trim();
      return clean in this.data || this.dirtyFields.has(clean);
    }
    if (!fieldPath) {
      return this.dirtyFields.size > 0 || !isDeepEqual(this.data, this.snapshot);
    }
    const clean = fieldPath.trim();
    if (this.dirtyFields.has(clean)) return true;
    for (const dirty of this.dirtyFields) {
      if (dirty.startsWith(`${clean}.`) || clean.startsWith(`${dirty}.`)) {
        return true;
      }
    }
    return !isDeepEqual(this.get(clean), this.readFrom(this.snapshot, clean));
  }

  public modifiedPaths(): string[] {
    if (this.isNew) {
      return Object.keys(this.data);
    }
    const paths = new Set<string>(this.dirtyFields);
    const allTopKeys = new Set([...Object.keys(this.snapshot), ...Object.keys(this.data)]);
    for (const key of allTopKeys) {
      if (!PROTECTED_SYSTEM_FIELDS.has(key) && !isDeepEqual(this.data[key], this.snapshot[key])) {
        paths.add(key);
      }
    }
    return [...paths].sort();
  }

  private readFrom(source: Record<string, unknown>, fieldPath: string): unknown {
    const clean = fieldPath.trim();
    if (!clean) return undefined;
    let cur: unknown = source;
    for (const segment of clean.split('.')) {
      if (typeof cur !== 'object' || cur === null) return undefined;
      cur = (cur as Record<string, unknown>)[segment];
    }
    return cur;
  }

  public get(fieldPath: string): unknown {
    return this.readFrom(this.data, fieldPath);
  }

  public set(fieldOrPatch: string | Record<string, unknown>, value?: unknown): this {
    if (typeof fieldOrPatch === 'string') {
      const segments = assertSafePath(fieldOrPatch);
      let cursor: Record<string, unknown> = this.data;
      for (let i = 0; i < segments.length - 1; i++) {
        const seg = segments[i]!;
        if (!isPlainRecord(cursor[seg])) {
          cursor[seg] = {};
        }
        cursor = cursor[seg] as Record<string, unknown>;
      }
      cursor[segments[segments.length - 1]!] = structuredClone(value);
      this.dirtyFields.add(segments.join('.'));
      return this;
    }

    if (!isPlainRecord(fieldOrPatch)) {
      throw new GitDBValidationError('set() expects a field path or a plain patch object.');
    }
    for (const [key, val] of Object.entries(fieldOrPatch)) {
      this.set(key, val);
    }
    return this;
  }

  public unset(fieldPath: string): this {
    const segments = assertSafePath(fieldPath);
    let cursor: Record<string, unknown> = this.data;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!;
      if (!isPlainRecord(cursor[seg])) {
        return this;
      }
      cursor = cursor[seg];
    }
    delete cursor[segments[segments.length - 1]!];
    this.dirtyFields.add(segments.join('.'));
    return this;
  }

  public async validate(): Promise<Record<string, unknown>> {
    const draft = stripSystemFields(this.data);
    await this.model.schema.runPreHooks('validate', {
      operation: 'validate',
      collection: this.model.collection,
      database: this.model.database,
      isNew: this.isNew,
      id: this._id,
      document: draft,
    });

    const existingId = this._id;
    let validated: Record<string, unknown>;
    try {
      if (this.isNew) {
        validated = assertValidationPassed(validateCreate(this.model.schema, draft));
      } else {
        if (!existingId) {
          throw new GitDBValidationError('Existing document requires an "_id" for validation.');
        }
        validated = assertValidationPassed(
          validateReplace(this.model.schema, draft, { existingId })
        );
      }
    } catch (err) {
      wrapValidationErr(err);
    }

    const existingCreatedAt = this.data['createdAt'];
    const existingUpdatedAt = this.data['updatedAt'];
    this.data = {
      ...(existingId ? { _id: existingId } : {}),
      ...validated,
      ...(typeof existingCreatedAt === 'string' ? { createdAt: existingCreatedAt } : {}),
      ...(typeof existingUpdatedAt === 'string' ? { updatedAt: existingUpdatedAt } : {}),
    };
    return validated;
  }

  public async save(options: DocumentSaveOptions = {}): Promise<this> {
    if (this.isNew) {
      const draft = stripSystemFields(this.data);
      const created = await this.model.create(draft as TDocument, {
        validateBeforeSend: options.validateBeforeSend,
        signal: options.signal,
      });
      this.adoptCommittedRecord(created);
      return this;
    }

    const id = this._id;
    if (!id) {
      throw new GitDBValidationError('Existing document cannot be saved without an "_id".');
    }
    try {
      assertValidObjectId(id);
    } catch (err) {
      wrapValidationErr(err);
    }

    const expectedRevision = options.revision ?? this.revision;
    if (!expectedRevision) {
      throw new GitDBPreconditionError(
        'Optimistic revision ("revision" / If-Match) is required before saving an existing document.'
      );
    }

    const hadDirectChanges = this.isModified();
    const draft = stripSystemFields(this.data);

    await this.model.schema.runPreHooks('validate', {
      operation: 'validate',
      collection: this.model.collection,
      database: this.model.database,
      isNew: false,
      id,
      document: draft,
    });

    let payload: Record<string, unknown> = draft;
    if (options.validateBeforeSend ?? true) {
      try {
        payload = assertValidationPassed(
          validateReplace(this.model.schema, draft, { existingId: id })
        );
      } catch (err) {
        wrapValidationErr(err);
      }
    }

    await this.model.schema.runPreHooks('save', {
      operation: 'save',
      collection: this.model.collection,
      database: this.model.database,
      isNew: false,
      id,
      document: payload,
    });

    const baseline = stripSystemFields(this.snapshot);
    if (!hadDirectChanges && isDeepEqual(payload, baseline)) {
      return this;
    }

    const updated = await this.model.commitDocumentReplace(id, payload, {
      revision: expectedRevision,
      signal: options.signal,
    });

    this.adoptCommittedRecord(updated);
    await this.model.schema.runPostHooks('save', {
      operation: 'save',
      collection: this.model.collection,
      database: this.model.database,
      isNew: false,
      id,
      document: updated.document,
      result: updated,
    });
    return this;
  }

  public async deleteOne(options: { revision?: string; signal?: AbortSignal } = {}): Promise<{
    deleted: true;
    _id: string;
    commitSha?: string | undefined;
  }> {
    if (this.isNew || !this._id) {
      throw new GitDBValidationError('Cannot deleteOne() on an unsaved document instance.');
    }
    const expectedRevision = options.revision ?? this.revision;
    if (!expectedRevision) {
      throw new GitDBPreconditionError(
        'Optimistic revision ("revision" / If-Match) is required before deleteOne().'
      );
    }
    return this.model.deleteById(this._id, {
      revision: expectedRevision,
      signal: options.signal,
    });
  }

  private adoptCommittedRecord(record: DocumentRecord<TDocument>): void {
    this.data = structuredClone(record.document);
    this.snapshot = structuredClone(this.data);
    this.revision = record.revision;
    this.path = record.path;
    this.commitSha = record.commitSha;
    this.isNew = false;
    this.dirtyFields.clear();
  }

  public toObject(): TDocument & SystemDocumentFields {
    return structuredClone(this.data) as TDocument & SystemDocumentFields;
  }

  public toJSON(): TDocument & SystemDocumentFields {
    return this.toObject();
  }

  public toRecord(): DocumentRecord<TDocument> {
    return {
      document: this.toObject(),
      revision: this.revision ?? '',
      path: this.path ?? '',
      ...(this.commitSha !== undefined ? { commitSha: this.commitSha } : {}),
    };
  }
}

/**
 * Wraps `DocumentInstance` in a lightweight Proxy supporting direct property reads & assignments
 * (`doc.title = 'Updated'`) alongside instance methods (`doc.save()`, `doc.toJSON()`).
 */
export function createDocumentProxy<TDocument extends Record<string, unknown>>(
  instance: DocumentInstance<TDocument>
): HydratedDocument<TDocument> {
  return new Proxy(instance, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') {
        const symVal: unknown = Reflect.get(target, prop, receiver);
        return symVal;
      }
      if (prop in target) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value === 'function') {
          return value.bind(target) as unknown;
        }
        return value;
      }
      return target.document[prop];
    },
    set(target, prop, value, receiver) {
      if (typeof prop === 'symbol') {
        return Reflect.set(target, prop, value, receiver);
      }
      if (RESERVED_INSTANCE_PROPERTIES.has(prop)) {
        if (prop === 'revision' || prop === 'path' || prop === 'commitSha' || prop === 'isNew') {
          return Reflect.set(target, prop, value, target);
        }
        throw new GitDBValidationError(
          `Cannot overwrite reserved DocumentInstance property "${prop}".`
        );
      }
      target.set(prop, value);
      return true;
    },
    has(target, prop) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(target.document, prop)) {
        return true;
      }
      return Reflect.has(target, prop);
    },
  }) as HydratedDocument<TDocument>;
}
