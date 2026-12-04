import {
  assertValidationPassed,
  assertValidObjectId,
  DEFAULT_DATABASE_NAME,
  Schema,
  SchemaValidationError,
  validateCollectionName,
  validateCreate,
  validateDatabaseName,
  validatePatch,
  validateReplace,
  type FieldOptionsInput,
  type SchemaFieldInput,
} from '@gitdb/schema';
import { GitDBNotFoundError, GitDBPreconditionError, GitDBValidationError } from './errors.js';
import type { GitDBHttpClient } from './http.js';

export interface SystemDocumentFields {
  _id: string;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

type InferConstructorType<T> = T extends StringConstructor | 'string'
  ? string
  : T extends NumberConstructor | 'number'
    ? number
    : T extends BooleanConstructor | 'boolean'
      ? boolean
      : T extends DateConstructor | 'date'
        ? string
        : T extends ArrayConstructor | 'array'
          ? unknown[]
          : T extends ObjectConstructor | 'object'
            ? Record<string, unknown>
            : unknown;

type InferFieldValue<T> = T extends readonly [infer U]
  ? Array<InferFieldValue<U>>
  : T extends FieldOptionsInput
    ? T['type'] extends ArrayConstructor | 'array'
      ? T['items'] extends SchemaFieldInput
        ? Array<InferFieldValue<T['items']>>
        : unknown[]
      : T['type'] extends ObjectConstructor | 'object'
        ? T['properties'] extends Record<string, SchemaFieldInput>
          ? InferFields<T['properties']>
          : Record<string, unknown>
        : InferConstructorType<T['type']>
    : T extends
          | StringConstructor
          | NumberConstructor
          | BooleanConstructor
          | DateConstructor
          | ArrayConstructor
          | ObjectConstructor
          | 'string'
          | 'number'
          | 'boolean'
          | 'date'
          | 'array'
          | 'object'
      ? InferConstructorType<T>
      : T extends Record<string, SchemaFieldInput>
        ? InferFields<T>
        : unknown;

type IsFieldRequired<T> = T extends { required: true }
  ? true
  : T extends { default: unknown }
    ? true
    : false;

type RequiredKeys<T extends Record<string, SchemaFieldInput>> = {
  [K in keyof T]: IsFieldRequired<T[K]> extends true ? K : never;
}[keyof T];

type OptionalKeys<T extends Record<string, SchemaFieldInput>> = Exclude<keyof T, RequiredKeys<T>>;

export type InferFields<T extends Record<string, SchemaFieldInput>> = {
  [K in RequiredKeys<T>]: InferFieldValue<T[K]>;
} & {
  [K in OptionalKeys<T>]?: InferFieldValue<T[K]> | undefined;
};

/**
 * Infers document payload type from a `@gitdb/schema` `Schema<TDefinition>`.
 */
export type InferSchemaType<TSchema> =
  TSchema extends Schema<infer TDef> ? InferFields<TDef> : Record<string, unknown>;

/**
 * Collision-free document envelope returned by `@gitdb/client` operations.
 * User document properties (even a user property literally named `"revision"`) live inside `document`,
 * while the Git blob ETag revision token lives separately on top-level `revision`.
 */
export interface DocumentRecord<TDocument = Record<string, unknown>> {
  document: TDocument & SystemDocumentFields;
  revision: string;
  path: string;
  commitSha?: string | undefined;
}

export interface DocumentListRef<TDocument = Record<string, unknown>> {
  _id: string;
  path: string;
  revision?: string | undefined;
  document?: (TDocument & SystemDocumentFields) | undefined;
}

export interface ListDocumentsPage<TDocument = Record<string, unknown>> {
  items: Array<DocumentListRef<TDocument>>;
  nextCursor?: string | undefined;
  limit: number;
}

export interface CreateOptions {
  validateBeforeSend?: boolean | undefined;
  idempotencyKey?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface FindByIdOptions {
  bypassCache?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface RevisionWriteOptions {
  revision: string;
  validateBeforeSend?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface DeleteOptions {
  revision: string;
  signal?: AbortSignal | undefined;
}

export interface ListOptions {
  limit?: number | undefined;
  cursor?: string | undefined;
  includeValues?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

function wrapSchemaError(err: unknown): never {
  if (err instanceof SchemaValidationError) {
    throw new GitDBValidationError(err.message, err.issues);
  }
  throw err;
}

function assertValidObjectIdLocal(id: string): string {
  try {
    return assertValidObjectId(id, '_id');
  } catch (err) {
    wrapSchemaError(err);
  }
}

function requireRevision(revision: string): string {
  const clean = typeof revision === 'string' ? revision.trim() : '';
  if (!clean) {
    throw new GitDBPreconditionError(
      'Optimistic concurrency "revision" option is required on update/replace/delete operations.'
    );
  }
  return clean;
}

/**
 * Bound collection ODM model exposing explicit single-document CRUD and bounded cursor listing.
 * Deliberately omits `find()`, `findOne()`, `updateMany()`, and arbitrary multi-doc scans in v1.
 */
export class Model<TDocument extends Record<string, unknown> = Record<string, unknown>> {
  public readonly database: string;
  public readonly collection: string;
  public readonly schema: Schema;
  private readonly http: GitDBHttpClient;

  constructor(
    collection: string,
    schema: Schema,
    http: GitDBHttpClient,
    database = DEFAULT_DATABASE_NAME
  ) {
    this.database = validateDatabaseName(database);
    this.collection = validateCollectionName(collection);
    this.schema = schema;
    this.http = http;
  }

  private collectionBasePath(): string {
    if (this.database !== DEFAULT_DATABASE_NAME) {
      return `/api/v1/databases/${encodeURIComponent(this.database)}/collections/${encodeURIComponent(this.collection)}/documents`;
    }
    return `/api/v1/collections/${encodeURIComponent(this.collection)}/documents`;
  }

  public async create(
    input: TDocument,
    options: CreateOptions = {}
  ): Promise<DocumentRecord<TDocument>> {
    let payload: Record<string, unknown> = input;
    if (options.validateBeforeSend ?? true) {
      try {
        payload = assertValidationPassed(validateCreate(this.schema, input));
      } catch (err) {
        wrapSchemaError(err);
      }
    }

    const res = await this.http.request<DocumentRecord<TDocument>>(this.collectionBasePath(), {
      method: 'POST',
      body: payload,
      headers: options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
      signal: options.signal,
    });
    return res.data;
  }

  public async findById(
    id: string,
    options: FindByIdOptions = {}
  ): Promise<DocumentRecord<TDocument> | null> {
    const validId = assertValidObjectIdLocal(id);
    const query = options.bypassCache ? '?bypassCache=true' : '';
    try {
      const res = await this.http.request<DocumentRecord<TDocument>>(
        `${this.collectionBasePath()}/${encodeURIComponent(validId)}${query}`,
        {
          method: 'GET',
          signal: options.signal,
        }
      );
      return res.data;
    } catch (err) {
      if (err instanceof GitDBNotFoundError) {
        return null;
      }
      throw err;
    }
  }

  public async updateById(
    id: string,
    patch: Partial<TDocument>,
    options: RevisionWriteOptions
  ): Promise<DocumentRecord<TDocument>> {
    const validId = assertValidObjectIdLocal(id);
    const revision = requireRevision(options.revision);

    let payload: Record<string, unknown> = patch;
    if (options.validateBeforeSend ?? true) {
      try {
        payload = assertValidationPassed(
          validatePatch(this.schema, patch, { existingId: validId })
        );
      } catch (err) {
        wrapSchemaError(err);
      }
    }

    const res = await this.http.request<DocumentRecord<TDocument>>(
      `${this.collectionBasePath()}/${encodeURIComponent(validId)}`,
      {
        method: 'PATCH',
        body: payload,
        headers: { 'If-Match': revision },
        signal: options.signal,
      }
    );
    return res.data;
  }

  public async replaceById(
    id: string,
    doc: TDocument,
    options: RevisionWriteOptions
  ): Promise<DocumentRecord<TDocument>> {
    const validId = assertValidObjectIdLocal(id);
    const revision = requireRevision(options.revision);

    let payload: Record<string, unknown> = doc;
    if (options.validateBeforeSend ?? true) {
      try {
        payload = assertValidationPassed(
          validateReplace(this.schema, doc, { existingId: validId })
        );
      } catch (err) {
        wrapSchemaError(err);
      }
    }

    const res = await this.http.request<DocumentRecord<TDocument>>(
      `${this.collectionBasePath()}/${encodeURIComponent(validId)}`,
      {
        method: 'PUT',
        body: payload,
        headers: { 'If-Match': revision },
        signal: options.signal,
      }
    );
    return res.data;
  }

  public async deleteById(
    id: string,
    options: DeleteOptions
  ): Promise<{ deleted: true; _id: string; commitSha?: string | undefined }> {
    const validId = assertValidObjectIdLocal(id);
    const revision = requireRevision(options.revision);

    const res = await this.http.request<{
      deleted: true;
      _id: string;
      commitSha?: string | undefined;
    }>(`${this.collectionBasePath()}/${encodeURIComponent(validId)}`, {
      method: 'DELETE',
      headers: { 'If-Match': revision },
      signal: options.signal,
    });
    return res.data;
  }

  public async list(options: ListOptions = {}): Promise<ListDocumentsPage<TDocument>> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) {
      params.set('limit', String(options.limit));
    }
    if (options.cursor !== undefined) {
      params.set('cursor', options.cursor);
    }
    const qs = params.toString();
    const res = await this.http.request<ListDocumentsPage<TDocument>>(
      `${this.collectionBasePath()}${qs ? `?${qs}` : ''}`,
      {
        method: 'GET',
        signal: options.signal,
      }
    );

    if (!options.includeValues || res.data.items.length === 0) {
      return res.data;
    }

    // Hydrate bounded page with concurrency capped at 4.
    const hydrated = new Array<DocumentListRef<TDocument>>(res.data.items.length);
    let cursorIdx = 0;
    const concurrency = Math.min(4, res.data.items.length);

    const worker = async (): Promise<void> => {
      while (cursorIdx < res.data.items.length) {
        const idx = cursorIdx++;
        const item = res.data.items[idx]!;
        const record = await this.findById(item._id, { signal: options.signal });
        hydrated[idx] = record
          ? {
              _id: item._id,
              path: item.path,
              revision: record.revision,
              document: record.document,
            }
          : item;
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    return {
      items: hydrated,
      nextCursor: res.data.nextCursor,
      limit: res.data.limit,
    };
  }
}
