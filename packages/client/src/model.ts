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
  type SerializedSchema,
} from '@gitdb/schema';
import {
  DocumentInstance,
  createDocumentProxy,
  type HydratedDocument,
} from './document-instance.js';
import { GitDBNotFoundError, GitDBPreconditionError, GitDBValidationError } from './errors.js';
import type { GitDBHttpClient } from './http.js';
import {
  normalizeQuerySort,
  QueryBuilder,
  type CountQueryResult,
  type FindPageResult,
  type QueryExecutionParams,
  type QueryFilter,
  type QuerySortInput,
} from './query-builder.js';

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

type ApplyNullable<T, TVal> = T extends { nullable: true } ? TVal | null : TVal;

type InferFieldValue<T> = T extends readonly [infer U]
  ? Array<InferFieldValue<U>>
  : T extends FieldOptionsInput
    ? ApplyNullable<
        T,
        T['type'] extends ArrayConstructor | 'array'
          ? T['items'] extends SchemaFieldInput
            ? Array<InferFieldValue<T['items']>>
            : unknown[]
          : T['type'] extends ObjectConstructor | 'object'
            ? T['properties'] extends Record<string, SchemaFieldInput>
              ? InferFields<T['properties']>
              : Record<string, unknown>
            : InferConstructorType<T['type']>
      >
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

export type FieldProjectionInput = string | readonly string[] | Record<string, 0 | 1 | boolean>;

export interface PopulatePathSpec {
  path: string;
  select?: FieldProjectionInput | undefined;
}

export type PopulateInput = string | PopulatePathSpec | ReadonlyArray<string | PopulatePathSpec>;

export interface FindByIdOptions {
  bypassCache?: boolean | undefined;
  populate?: PopulateInput | undefined;
  select?: FieldProjectionInput | undefined;
  projection?: FieldProjectionInput | undefined;
  signal?: AbortSignal | undefined;
}

export interface FindOptions {
  projection?: FieldProjectionInput | undefined;
  select?: FieldProjectionInput | undefined;
  sort?: QuerySortInput | undefined;
  limit?: number | undefined;
  skip?: number | undefined;
  cursor?: string | undefined;
  populate?: PopulateInput | undefined;
  bypassCache?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface InsertManyOptions {
  validateBeforeSend?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface InsertManyResult<TDocument = Record<string, unknown>> {
  insertedCount: number;
  items: Array<DocumentRecord<TDocument>>;
  commitSha: string;
}

export interface UpdateOneOptions {
  upsert?: boolean | undefined;
  populate?: PopulateInput | undefined;
  revision?: string | undefined;
  bypassCache?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface UpdateOneResult<TDocument = Record<string, unknown>> {
  matchedCount: number;
  modifiedCount: number;
  upsertedCount: number;
  upsertedId?: string | undefined;
  document: DocumentRecord<TDocument> | null;
  commitSha?: string | undefined;
}

export interface UpdateManyResult {
  matchedCount: number;
  modifiedCount: number;
  commitSha?: string | undefined;
}

export interface FindOneAndUpdateOptions extends UpdateOneOptions {
  returnDocument?: 'before' | 'after' | undefined;
  new?: boolean | undefined;
}

export interface ReplaceOneOptions {
  revision?: string | undefined;
  validateBeforeSend?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface ReplaceOneResult<TDocument = Record<string, unknown>> {
  matchedCount: number;
  modifiedCount: number;
  document?: DocumentRecord<TDocument> | undefined;
  commitSha?: string | undefined;
}

export interface DeleteOneQueryResult<TDocument = Record<string, unknown>> {
  deletedCount: number;
  deleted?: DocumentRecord<TDocument> | undefined;
  commitSha?: string | undefined;
  treeSha?: string | undefined;
}

export interface DeleteManyQueryResult {
  deletedCount: number;
  deletedIds: string[];
  commitSha?: string | undefined;
  treeSha?: string | undefined;
}

export type ModelConstructor<TDocument extends Record<string, unknown>> = Model<TDocument> &
  (new (initialData?: Partial<TDocument>) => HydratedDocument<TDocument>);

export interface FindByRefOptions {
  targetCollection?: string | undefined;
  targetDatabase?: string | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
  includeValues?: boolean | undefined;
  populate?: PopulateInput | undefined;
  bypassCache?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface FindByRefPage<TDocument = Record<string, unknown>> {
  database: string;
  collection: string;
  parentId: string;
  childDatabase: string;
  childCollection: string;
  field?: string | undefined;
  items: Array<DocumentListRef<TDocument>>;
  totalCount: number;
  nextCursor?: string | undefined;
  limit: number;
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
  populate?: PopulateInput | undefined;
  bypassCache?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export type SyncSchemaStrategy = 'create-if-missing' | 'update';

export interface SyncSchemaOptions {
  strategy?: SyncSchemaStrategy | undefined;
  expectedRevision?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface SyncSchemaResult {
  database: string;
  collection: string;
  status: 'created' | 'updated' | 'unchanged';
  drifted: boolean;
  revision?: string | undefined;
  schema: SerializedSchema;
}

function serializePopulateParam(populate: PopulateInput): string {
  return typeof populate === 'string' ? populate : JSON.stringify(populate);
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

  private collectionRootPath(): string {
    if (this.database !== DEFAULT_DATABASE_NAME) {
      return `/api/v1/databases/${encodeURIComponent(this.database)}/collections/${encodeURIComponent(this.collection)}`;
    }
    return `/api/v1/collections/${encodeURIComponent(this.collection)}`;
  }

  private collectionBasePath(): string {
    return `${this.collectionRootPath()}/documents`;
  }

  private collectionSchemaPath(): string {
    return `${this.collectionRootPath()}/schema`;
  }

  /**
   * Instantiates an unsaved Mongoose-style `DocumentInstance` wrapped in a property Proxy.
   */
  public new(initialData: Partial<TDocument> = {}): HydratedDocument<TDocument> {
    return createDocumentProxy(new DocumentInstance<TDocument>(this, initialData, { isNew: true }));
  }

  /**
   * Hydrates a persisted `DocumentRecord` into a dirty-tracked `DocumentInstance` Proxy.
   */
  public hydrate(record: DocumentRecord<TDocument>): HydratedDocument<TDocument> {
    return createDocumentProxy(
      new DocumentInstance<TDocument>(this, record.document, {
        isNew: false,
        revision: record.revision,
        path: record.path,
        commitSha: record.commitSha,
      })
    );
  }

  /**
   * Internal save helper invoked by `DocumentInstance.save()` after local validate/save hooks.
   */
  public async commitDocumentReplace(
    id: string,
    payload: Record<string, unknown>,
    options: RevisionWriteOptions
  ): Promise<DocumentRecord<TDocument>> {
    const validId = assertValidObjectIdLocal(id);
    const revision = requireRevision(options.revision);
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

  public async syncSchema(options: SyncSchemaOptions = {}): Promise<SyncSchemaResult> {
    const strategy = options.strategy ?? 'update';
    const qs = `?strategy=${encodeURIComponent(strategy)}`;
    const res = await this.http.request<SyncSchemaResult>(`${this.collectionSchemaPath()}${qs}`, {
      method: 'PUT',
      body: {
        strategy,
        schema: this.schema.toSerializableSchema(),
      },
      headers: options.expectedRevision ? { 'If-Match': options.expectedRevision } : undefined,
      signal: options.signal,
    });
    return res.data;
  }

  public async create(
    input: TDocument,
    options: CreateOptions = {}
  ): Promise<DocumentRecord<TDocument>> {
    const draft: Record<string, unknown> = { ...input };
    await this.schema.runPreHooks('validate', {
      operation: 'validate',
      collection: this.collection,
      database: this.database,
      isNew: true,
      document: draft,
    });

    let payload: Record<string, unknown> = draft;
    if (options.validateBeforeSend ?? true) {
      try {
        payload = assertValidationPassed(validateCreate(this.schema, draft));
      } catch (err) {
        wrapSchemaError(err);
      }
    }

    await this.schema.runPreHooks('save', {
      operation: 'save',
      collection: this.collection,
      database: this.database,
      isNew: true,
      document: payload,
    });
    await this.schema.runPreHooks('create', {
      operation: 'create',
      collection: this.collection,
      database: this.database,
      isNew: true,
      document: payload,
    });

    const res = await this.http.request<DocumentRecord<TDocument>>(this.collectionBasePath(), {
      method: 'POST',
      body: payload,
      headers: options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
      signal: options.signal,
    });

    await this.schema.runPostHooks('create', {
      operation: 'create',
      collection: this.collection,
      database: this.database,
      isNew: true,
      document: res.data.document,
      result: res.data,
    });
    await this.schema.runPostHooks('save', {
      operation: 'save',
      collection: this.collection,
      database: this.database,
      isNew: true,
      document: res.data.document,
      result: res.data,
    });
    return res.data;
  }

  public findById(
    id: string,
    options: FindByIdOptions = {}
  ): QueryBuilder<DocumentRecord<TDocument> | null> {
    return new QueryBuilder<DocumentRecord<TDocument> | null>(
      async (params) => {
        const validId = assertValidObjectIdLocal(id);
        await this.schema.runPreHooks('findOne', {
          operation: 'findOne',
          collection: this.collection,
          database: this.database,
          id: validId,
          filter: { _id: validId },
        });

        let result: DocumentRecord<TDocument> | null = null;
        if (params.projection !== undefined) {
          const res = await this.http.request<FindPageResult<TDocument>>(
            `${this.collectionRootPath()}/find`,
            {
              method: 'POST',
              body: {
                filter: { _id: validId },
                limit: 1,
                projection: params.projection,
                ...(params.populate !== undefined ? { populate: params.populate } : {}),
                ...(params.bypassCache ? { bypassCache: true } : {}),
              },
              signal: params.signal,
            }
          );
          result = res.data.items[0] ?? null;
        } else {
          const qsParams = new URLSearchParams();
          if (params.bypassCache) qsParams.set('bypassCache', 'true');
          if (params.populate !== undefined) {
            qsParams.set('populate', serializePopulateParam(params.populate));
          }
          const qs = qsParams.toString();
          const query = qs ? `?${qs}` : '';
          try {
            const res = await this.http.request<DocumentRecord<TDocument>>(
              `${this.collectionBasePath()}/${encodeURIComponent(validId)}${query}`,
              {
                method: 'GET',
                signal: params.signal,
              }
            );
            result = res.data;
          } catch (err) {
            if (!(err instanceof GitDBNotFoundError)) {
              throw err;
            }
          }
        }

        await this.schema.runPostHooks('findOne', {
          operation: 'findOne',
          collection: this.collection,
          database: this.database,
          id: validId,
          filter: { _id: validId },
          ...(result ? { document: result.document } : {}),
          result,
        });
        return result;
      },
      {
        projection: options.projection ?? options.select,
        populate: options.populate,
        bypassCache: options.bypassCache,
        signal: options.signal,
      }
    );
  }

  private async executeFindRequest(
    filter: QueryFilter,
    params: QueryExecutionParams
  ): Promise<FindPageResult<TDocument>> {
    await this.schema.runPreHooks('find', {
      operation: 'find',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
    });

    const res = await this.http.request<FindPageResult<TDocument>>(
      `${this.collectionRootPath()}/find`,
      {
        method: 'POST',
        body: {
          filter,
          ...(params.projection !== undefined ? { projection: params.projection } : {}),
          ...(params.sort !== undefined ? { sort: params.sort } : {}),
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
          ...(params.skip !== undefined ? { skip: params.skip } : {}),
          ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
          ...(params.populate !== undefined ? { populate: params.populate } : {}),
          ...(params.bypassCache ? { bypassCache: true } : {}),
        },
        signal: params.signal,
      }
    );

    await this.schema.runPostHooks('find', {
      operation: 'find',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
      result: res.data,
    });
    return res.data;
  }

  /**
   * Executes a Mongo-style filtered query returning a chainable `QueryBuilder` yielding matching documents.
   */
  public find(
    filter: QueryFilter = {},
    options: FindOptions = {}
  ): QueryBuilder<Array<DocumentRecord<TDocument>>> {
    return new QueryBuilder<Array<DocumentRecord<TDocument>>>(
      async (params) => {
        const page = await this.executeFindRequest(filter, params);
        return page.items;
      },
      {
        projection: options.projection ?? options.select,
        sort: normalizeQuerySort(options.sort),
        limit: options.limit,
        skip: options.skip,
        cursor: options.cursor,
        populate: options.populate,
        bypassCache: options.bypassCache,
        signal: options.signal,
      }
    );
  }

  /**
   * Executes a Mongo-style filtered query returning pagination metadata, index strategy, and cursor.
   */
  public findPage(
    filter: QueryFilter = {},
    options: FindOptions = {}
  ): QueryBuilder<FindPageResult<TDocument>> {
    return new QueryBuilder<FindPageResult<TDocument>>(
      (params) => this.executeFindRequest(filter, params),
      {
        projection: options.projection ?? options.select,
        sort: normalizeQuerySort(options.sort),
        limit: options.limit,
        skip: options.skip,
        cursor: options.cursor,
        populate: options.populate,
        bypassCache: options.bypassCache,
        signal: options.signal,
      }
    );
  }

  /**
   * Executes a filtered query returning at most one matching document (`DocumentRecord | null`).
   */
  public findOne(
    filter: QueryFilter = {},
    options: FindOptions = {}
  ): QueryBuilder<DocumentRecord<TDocument> | null> {
    return new QueryBuilder<DocumentRecord<TDocument> | null>(
      async (params) => {
        await this.schema.runPreHooks('findOne', {
          operation: 'findOne',
          collection: this.collection,
          database: this.database,
          filter: { ...filter },
        });

        const res = await this.http.request<FindPageResult<TDocument>>(
          `${this.collectionRootPath()}/find`,
          {
            method: 'POST',
            body: {
              filter,
              limit: 1,
              ...(params.projection !== undefined ? { projection: params.projection } : {}),
              ...(params.sort !== undefined ? { sort: params.sort } : {}),
              ...(params.skip !== undefined ? { skip: params.skip } : {}),
              ...(params.populate !== undefined ? { populate: params.populate } : {}),
              ...(params.bypassCache ? { bypassCache: true } : {}),
            },
            signal: params.signal,
          }
        );

        const match = res.data.items[0] ?? null;
        await this.schema.runPostHooks('findOne', {
          operation: 'findOne',
          collection: this.collection,
          database: this.database,
          filter: { ...filter },
          ...(match ? { id: match.document._id, document: match.document } : {}),
          result: match,
        });
        return match;
      },
      {
        projection: options.projection ?? options.select,
        sort: normalizeQuerySort(options.sort),
        skip: options.skip,
        populate: options.populate,
        bypassCache: options.bypassCache,
        signal: options.signal,
      }
    );
  }

  /**
   * Returns `{ _id }` for the first matching document, or `null` if none exists.
   */
  public exists(
    filter: QueryFilter = {},
    options: { bypassCache?: boolean | undefined; signal?: AbortSignal | undefined } = {}
  ): QueryBuilder<{ _id: string } | null> {
    return new QueryBuilder<{ _id: string } | null>(
      async (params) => {
        await this.schema.runPreHooks('findOne', {
          operation: 'findOne',
          collection: this.collection,
          database: this.database,
          filter: { ...filter },
        });
        const res = await this.http.request<FindPageResult<TDocument>>(
          `${this.collectionRootPath()}/find`,
          {
            method: 'POST',
            body: {
              filter,
              limit: 1,
              projection: ['_id'],
              ...(params.bypassCache ? { bypassCache: true } : {}),
            },
            signal: params.signal,
          }
        );
        const first = res.data.items[0];
        const result = first ? { _id: first.document._id } : null;
        await this.schema.runPostHooks('findOne', {
          operation: 'findOne',
          collection: this.collection,
          database: this.database,
          filter: { ...filter },
          ...(result ? { id: result._id } : {}),
          result,
        });
        return result;
      },
      {
        bypassCache: options.bypassCache,
        signal: options.signal,
      }
    );
  }

  /**
   * Counts matching documents via the index-accelerated server `/count` planner.
   */
  public countDocuments(
    filter: QueryFilter = {},
    options: { bypassCache?: boolean | undefined; signal?: AbortSignal | undefined } = {}
  ): QueryBuilder<number> {
    return new QueryBuilder<number>(
      async (params) => {
        const res = await this.countDocumentsWithMeta(filter, {
          bypassCache: params.bypassCache,
          signal: params.signal,
        }).exec();
        return res.count;
      },
      {
        bypassCache: options.bypassCache,
        signal: options.signal,
      }
    );
  }

  /**
   * Counts matching documents and returns query planner execution metadata (`indexed`, `strategy`, `scanned`, `apiCalls`).
   */
  public countDocumentsWithMeta(
    filter: QueryFilter = {},
    options: { bypassCache?: boolean | undefined; signal?: AbortSignal | undefined } = {}
  ): QueryBuilder<CountQueryResult> {
    return new QueryBuilder<CountQueryResult>(
      async (params) => {
        await this.schema.runPreHooks('find', {
          operation: 'find',
          collection: this.collection,
          database: this.database,
          filter: { ...filter },
        });
        const res = await this.http.request<CountQueryResult>(
          `${this.collectionRootPath()}/count`,
          {
            method: 'POST',
            body: {
              filter,
              ...(params.bypassCache ? { bypassCache: true } : {}),
            },
            signal: params.signal,
          }
        );
        await this.schema.runPostHooks('find', {
          operation: 'find',
          collection: this.collection,
          database: this.database,
          filter: { ...filter },
          result: res.data,
        });
        return res.data;
      },
      {
        bypassCache: options.bypassCache,
        signal: options.signal,
      }
    );
  }

  public async findByUnique(
    keyFields: Record<string, unknown>,
    options: FindByIdOptions = {}
  ): Promise<DocumentRecord<TDocument> | null> {
    if (
      typeof keyFields !== 'object' ||
      keyFields === null ||
      Array.isArray(keyFields) ||
      Object.keys(keyFields).length === 0
    ) {
      throw new GitDBValidationError('findByUnique requires a non-empty key object.');
    }

    await this.schema.runPreHooks('findOne', {
      operation: 'findOne',
      collection: this.collection,
      database: this.database,
      filter: { ...keyFields },
    });

    const lookupPath = this.collectionBasePath().replace(/\/documents$/, '/lookup');
    let result: DocumentRecord<TDocument> | null = null;
    try {
      const res = await this.http.request<DocumentRecord<TDocument>>(lookupPath, {
        method: 'POST',
        body: {
          filter: keyFields,
          uniqueOnly: true,
          ...(options.bypassCache ? { bypassCache: true } : {}),
          ...(options.populate !== undefined ? { populate: options.populate } : {}),
        },
        signal: options.signal,
      });
      result = res.data;
    } catch (err) {
      if (!(err instanceof GitDBNotFoundError)) {
        throw err;
      }
    }

    await this.schema.runPostHooks('findOne', {
      operation: 'findOne',
      collection: this.collection,
      database: this.database,
      filter: { ...keyFields },
      ...(result ? { document: result.document } : {}),
      result,
    });
    return result;
  }

  public async lookupByIndex(
    filter: Record<string, unknown>,
    options: ListOptions = {}
  ): Promise<{
    database: string;
    collection: string;
    indexed: true;
    indexName: string;
    indexType: 'unique' | 'secondary';
    items: Array<DocumentRecord<TDocument>>;
    totalCount: number;
    nextCursor?: string | undefined;
  }> {
    if (
      typeof filter !== 'object' ||
      filter === null ||
      Array.isArray(filter) ||
      Object.keys(filter).length === 0
    ) {
      throw new GitDBValidationError('lookupByIndex requires a non-empty filter object.');
    }

    await this.schema.runPreHooks('find', {
      operation: 'find',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
    });

    const lookupPath = this.collectionBasePath().replace(/\/documents$/, '/lookup');
    const res = await this.http.request<{
      database: string;
      collection: string;
      indexed: true;
      indexName: string;
      indexType: 'unique' | 'secondary';
      items: Array<DocumentRecord<TDocument>>;
      totalCount: number;
      nextCursor?: string | undefined;
    }>(lookupPath, {
      method: 'POST',
      body: {
        filter,
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
        ...(options.bypassCache ? { bypassCache: true } : {}),
        ...(options.populate !== undefined ? { populate: options.populate } : {}),
      },
      signal: options.signal,
    });

    await this.schema.runPostHooks('find', {
      operation: 'find',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
      result: res.data,
    });
    return res.data;
  }

  public async findByRef(
    field: string,
    parentId: string,
    options: FindByRefOptions = {}
  ): Promise<FindByRefPage<TDocument>> {
    const cleanField = typeof field === 'string' ? field.trim() : '';
    if (!cleanField) {
      throw new GitDBValidationError('findByRef requires a non-empty relation field path.');
    }
    const validParentId = assertValidObjectIdLocal(parentId);
    const rel = this.schema.getRelations().find((r) => r.fieldPath === cleanField);
    const targetCol = options.targetCollection ?? rel?.targetCollection;
    if (!targetCol) {
      throw new GitDBValidationError(
        `Field "${cleanField}" is not a declared ref on "${this.collection}"; pass targetCollection to override.`
      );
    }
    const targetDb = options.targetDatabase ?? rel?.targetDatabase ?? this.database;

    await this.schema.runPreHooks('find', {
      operation: 'find',
      collection: this.collection,
      database: this.database,
      filter: { [cleanField]: validParentId },
    });

    const parentDocBase =
      targetDb !== DEFAULT_DATABASE_NAME
        ? `/api/v1/databases/${encodeURIComponent(targetDb)}/collections/${encodeURIComponent(targetCol)}/documents`
        : `/api/v1/collections/${encodeURIComponent(targetCol)}/documents`;

    const params = new URLSearchParams();
    if (targetDb !== this.database) params.set('childDatabase', this.database);
    params.set('field', cleanField);
    params.set('includeValues', options.includeValues === false ? 'false' : 'true');
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.cursor) params.set('cursor', options.cursor);
    if (options.bypassCache) params.set('bypassCache', 'true');
    if (options.populate !== undefined) {
      params.set('populate', serializePopulateParam(options.populate));
    }

    const res = await this.http.request<FindByRefPage<TDocument>>(
      `${parentDocBase}/${encodeURIComponent(validParentId)}/references/${encodeURIComponent(this.collection)}?${params.toString()}`,
      { method: 'GET', signal: options.signal }
    );

    await this.schema.runPostHooks('find', {
      operation: 'find',
      collection: this.collection,
      database: this.database,
      filter: { [cleanField]: validParentId },
      result: res.data,
    });
    return res.data;
  }

  public async updateById(
    id: string,
    patch: Partial<TDocument>,
    options: RevisionWriteOptions
  ): Promise<DocumentRecord<TDocument>> {
    const validId = assertValidObjectIdLocal(id);
    const revision = requireRevision(options.revision);

    const patchDraft: Record<string, unknown> = { ...patch };
    await this.schema.runPreHooks('validate', {
      operation: 'validate',
      collection: this.collection,
      database: this.database,
      isNew: false,
      id: validId,
      patch: patchDraft,
    });

    let payload: Record<string, unknown> = patchDraft;
    if (options.validateBeforeSend ?? true) {
      try {
        payload = assertValidationPassed(
          validatePatch(this.schema, patchDraft, { existingId: validId })
        );
      } catch (err) {
        wrapSchemaError(err);
      }
    }

    await this.schema.runPreHooks('updateOne', {
      operation: 'updateOne',
      collection: this.collection,
      database: this.database,
      isNew: false,
      id: validId,
      patch: payload,
      filter: { _id: validId },
    });

    const res = await this.http.request<DocumentRecord<TDocument>>(
      `${this.collectionBasePath()}/${encodeURIComponent(validId)}`,
      {
        method: 'PATCH',
        body: payload,
        headers: { 'If-Match': revision },
        signal: options.signal,
      }
    );
    await this.schema.runPostHooks('updateOne', {
      operation: 'updateOne',
      collection: this.collection,
      database: this.database,
      isNew: false,
      id: validId,
      document: res.data.document,
      result: res.data,
    });
    return res.data;
  }

  public async replaceById(
    id: string,
    doc: TDocument,
    options: RevisionWriteOptions
  ): Promise<DocumentRecord<TDocument>> {
    const validId = assertValidObjectIdLocal(id);
    const revision = requireRevision(options.revision);

    const docDraft: Record<string, unknown> = { ...doc };
    await this.schema.runPreHooks('validate', {
      operation: 'validate',
      collection: this.collection,
      database: this.database,
      isNew: false,
      id: validId,
      document: docDraft,
    });

    let payload: Record<string, unknown> = docDraft;
    if (options.validateBeforeSend ?? true) {
      try {
        payload = assertValidationPassed(
          validateReplace(this.schema, docDraft, { existingId: validId })
        );
      } catch (err) {
        wrapSchemaError(err);
      }
    }

    await this.schema.runPreHooks('updateOne', {
      operation: 'updateOne',
      collection: this.collection,
      database: this.database,
      isNew: false,
      id: validId,
      document: payload,
      filter: { _id: validId },
    });

    const res = await this.http.request<DocumentRecord<TDocument>>(
      `${this.collectionBasePath()}/${encodeURIComponent(validId)}`,
      {
        method: 'PUT',
        body: payload,
        headers: { 'If-Match': revision },
        signal: options.signal,
      }
    );
    await this.schema.runPostHooks('updateOne', {
      operation: 'updateOne',
      collection: this.collection,
      database: this.database,
      isNew: false,
      id: validId,
      document: res.data.document,
      result: res.data,
    });
    return res.data;
  }

  public async deleteById(
    id: string,
    options: DeleteOptions
  ): Promise<{ deleted: true; _id: string; commitSha?: string | undefined }> {
    const validId = assertValidObjectIdLocal(id);
    const revision = requireRevision(options.revision);

    await this.schema.runPreHooks('deleteOne', {
      operation: 'deleteOne',
      collection: this.collection,
      database: this.database,
      id: validId,
      filter: { _id: validId },
    });

    const res = await this.http.request<{
      deleted: true;
      _id: string;
      commitSha?: string | undefined;
    }>(`${this.collectionBasePath()}/${encodeURIComponent(validId)}`, {
      method: 'DELETE',
      headers: { 'If-Match': revision },
      signal: options.signal,
    });
    await this.schema.runPostHooks('deleteOne', {
      operation: 'deleteOne',
      collection: this.collection,
      database: this.database,
      id: validId,
      result: res.data,
    });
    return res.data;
  }

  public async list(options: ListOptions = {}): Promise<ListDocumentsPage<TDocument>> {
    await this.schema.runPreHooks('find', {
      operation: 'find',
      collection: this.collection,
      database: this.database,
      filter: {},
    });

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
      await this.schema.runPostHooks('find', {
        operation: 'find',
        collection: this.collection,
        database: this.database,
        result: res.data,
      });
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

    const pageResult: ListDocumentsPage<TDocument> = {
      items: hydrated,
      nextCursor: res.data.nextCursor,
      limit: res.data.limit,
    };
    await this.schema.runPostHooks('find', {
      operation: 'find',
      collection: this.collection,
      database: this.database,
      result: pageResult,
    });
    return pageResult;
  }

  /**
   * Atomically inserts a bounded batch of documents in one commit after running local validation & save hooks.
   */
  public async insertMany(
    documents: ReadonlyArray<TDocument>,
    options: InsertManyOptions = {}
  ): Promise<InsertManyResult<TDocument>> {
    if (!Array.isArray(documents) || documents.length === 0) {
      throw new GitDBValidationError('insertMany() requires a non-empty array of documents.');
    }

    const preparedPayloads: Array<Record<string, unknown>> = [];
    for (const item of documents as readonly TDocument[]) {
      const draft: Record<string, unknown> = { ...item };
      await this.schema.runPreHooks('validate', {
        operation: 'validate',
        collection: this.collection,
        database: this.database,
        isNew: true,
        document: draft,
      });

      let payload: Record<string, unknown> = draft;
      if (options.validateBeforeSend ?? true) {
        try {
          payload = assertValidationPassed(validateCreate(this.schema, draft));
        } catch (err) {
          wrapSchemaError(err);
        }
      }

      await this.schema.runPreHooks('save', {
        operation: 'save',
        collection: this.collection,
        database: this.database,
        isNew: true,
        document: payload,
      });
      preparedPayloads.push(payload);
    }

    const res = await this.http.request<InsertManyResult<TDocument>>(
      `${this.collectionRootPath()}/insert-many`,
      {
        method: 'POST',
        body: { documents: preparedPayloads },
        signal: options.signal,
      }
    );

    for (const created of res.data.items) {
      await this.schema.runPostHooks('save', {
        operation: 'save',
        collection: this.collection,
        database: this.database,
        isNew: true,
        id: created.document._id,
        document: created.document,
        result: created,
      });
    }

    return res.data;
  }

  /**
   * Updates the first matching document using Mongo update operators (`$set`, `$inc`, `$push`, etc.).
   */
  public async updateOne(
    filter: QueryFilter,
    update: Record<string, unknown>,
    options: UpdateOneOptions = {}
  ): Promise<UpdateOneResult<TDocument>> {
    await this.schema.runPreHooks('updateOne', {
      operation: 'updateOne',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
      update: { ...update },
    });

    const headers = options.revision ? { 'If-Match': options.revision } : undefined;
    const res = await this.http.request<UpdateOneResult<TDocument>>(
      `${this.collectionRootPath()}/update-one`,
      {
        method: 'POST',
        body: {
          filter,
          update,
          ...(options.upsert ? { upsert: true } : {}),
          ...(options.populate !== undefined ? { populate: options.populate } : {}),
          ...(options.bypassCache ? { bypassCache: true } : {}),
        },
        headers,
        signal: options.signal,
      }
    );

    await this.schema.runPostHooks('updateOne', {
      operation: 'updateOne',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
      update: { ...update },
      ...(res.data.document
        ? { id: res.data.document.document._id, document: res.data.document.document }
        : {}),
      result: res.data,
    });
    return res.data;
  }

  /**
   * Updates up to `maxBulkMutationDocs` documents matching `filter` atomically in a single commit.
   */
  public async updateMany(
    filter: QueryFilter,
    update: Record<string, unknown>,
    options: { signal?: AbortSignal | undefined } = {}
  ): Promise<UpdateManyResult> {
    const res = await this.http.request<UpdateManyResult>(
      `${this.collectionRootPath()}/update-many`,
      {
        method: 'POST',
        body: { filter, update },
        signal: options.signal,
      }
    );
    return res.data;
  }

  /**
   * Atomically finds the first matching document, applies update operators, and returns `'before'` or `'after'`.
   */
  public async findOneAndUpdate(
    filter: QueryFilter,
    update: Record<string, unknown>,
    options: FindOneAndUpdateOptions = {}
  ): Promise<DocumentRecord<TDocument> | null> {
    const returnDocument = options.returnDocument ?? (options.new === false ? 'before' : 'after');

    await this.schema.runPreHooks('findOneAndUpdate', {
      operation: 'findOneAndUpdate',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
      update: { ...update },
      options: { ...options, returnDocument },
    });

    const headers = options.revision ? { 'If-Match': options.revision } : undefined;
    const res = await this.http.request<UpdateOneResult<TDocument>>(
      `${this.collectionRootPath()}/find-one-and-update`,
      {
        method: 'POST',
        body: {
          filter,
          update,
          returnDocument,
          ...(options.upsert ? { upsert: true } : {}),
          ...(options.populate !== undefined ? { populate: options.populate } : {}),
          ...(options.bypassCache ? { bypassCache: true } : {}),
        },
        headers,
        signal: options.signal,
      }
    );

    const doc = res.data.document ?? null;
    await this.schema.runPostHooks('findOneAndUpdate', {
      operation: 'findOneAndUpdate',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
      update: { ...update },
      ...(doc ? { id: doc.document._id, document: doc.document } : {}),
      result: doc,
    });
    return doc;
  }

  /**
   * Shorthand for `findOneAndUpdate({ _id: id }, update, options)`.
   */
  public async findByIdAndUpdate(
    id: string,
    update: Record<string, unknown>,
    options: FindOneAndUpdateOptions = {}
  ): Promise<DocumentRecord<TDocument> | null> {
    const validId = assertValidObjectIdLocal(id);
    return this.findOneAndUpdate({ _id: validId }, update, options);
  }

  /**
   * Replaces the first document matching `filter` via schema validation and optimistic concurrency.
   */
  public async replaceOne(
    filter: QueryFilter,
    replacement: TDocument,
    options: ReplaceOneOptions = {}
  ): Promise<ReplaceOneResult<TDocument>> {
    const target = await this.findOne(filter, { bypassCache: true, signal: options.signal });
    if (!target) {
      return { matchedCount: 0, modifiedCount: 0 };
    }
    const updated = await this.replaceById(target.document._id, replacement, {
      revision: options.revision ?? target.revision,
      validateBeforeSend: options.validateBeforeSend,
      signal: options.signal,
    });
    return {
      matchedCount: 1,
      modifiedCount: 1,
      document: updated,
      ...(updated.commitSha ? { commitSha: updated.commitSha } : {}),
    };
  }

  /**
   * Deletes the first document matching `filter`, enforcing referential integrity (`onDelete`).
   */
  public async deleteOne(
    filter: QueryFilter,
    options: { revision?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<DeleteOneQueryResult<TDocument>> {
    await this.schema.runPreHooks('deleteOne', {
      operation: 'deleteOne',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
    });

    const headers = options.revision ? { 'If-Match': options.revision } : undefined;
    const res = await this.http.request<DeleteOneQueryResult<TDocument>>(
      `${this.collectionRootPath()}/delete-one`,
      {
        method: 'POST',
        body: { filter },
        headers,
        signal: options.signal,
      }
    );

    await this.schema.runPostHooks('deleteOne', {
      operation: 'deleteOne',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
      ...(res.data.deleted
        ? { id: res.data.deleted.document._id, document: res.data.deleted.document }
        : {}),
      result: res.data,
    });
    return res.data;
  }

  /**
   * Deletes the first matching document and returns the removed `DocumentRecord | null`.
   */
  public async findOneAndDelete(
    filter: QueryFilter,
    options: { revision?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<DocumentRecord<TDocument> | null> {
    await this.schema.runPreHooks('deleteOne', {
      operation: 'deleteOne',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
    });

    const headers = options.revision ? { 'If-Match': options.revision } : undefined;
    const res = await this.http.request<DeleteOneQueryResult<TDocument>>(
      `${this.collectionRootPath()}/find-one-and-delete`,
      {
        method: 'POST',
        body: { filter },
        headers,
        signal: options.signal,
      }
    );

    const deletedDoc = res.data.deleted ?? null;
    await this.schema.runPostHooks('deleteOne', {
      operation: 'deleteOne',
      collection: this.collection,
      database: this.database,
      filter: { ...filter },
      ...(deletedDoc ? { id: deletedDoc.document._id, document: deletedDoc.document } : {}),
      result: deletedDoc,
    });
    return deletedDoc;
  }

  /**
   * Shorthand for `findOneAndDelete({ _id: id }, options)`.
   */
  public async findByIdAndDelete(
    id: string,
    options: { revision?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<DocumentRecord<TDocument> | null> {
    const validId = assertValidObjectIdLocal(id);
    return this.findOneAndDelete({ _id: validId }, options);
  }

  /**
   * Atomically deletes all matching documents up to `maxBulkMutationDocs`, running `onDelete` planning.
   */
  public async deleteMany(
    filter: QueryFilter = {},
    options: { signal?: AbortSignal | undefined } = {}
  ): Promise<DeleteManyQueryResult> {
    const res = await this.http.request<DeleteManyQueryResult>(
      `${this.collectionRootPath()}/delete-many`,
      {
        method: 'POST',
        body: { filter },
        signal: options.signal,
      }
    );
    return res.data;
  }
}

/**
 * Wraps a `Model<T>` instance inside a callable constructor so both `new User(doc)` and
 * static calls like `User.find()`, `User.findById()`, and `User.updateOne()` share one object.
 */
export function createConstructableModel<TDocument extends Record<string, unknown>>(
  collection: string,
  schema: Schema,
  http: GitDBHttpClient,
  database: string = DEFAULT_DATABASE_NAME
): ModelConstructor<TDocument> {
  const base = new Model<TDocument>(collection, schema, http, database);
  const ctor = function ConstructableGitDBModel(
    initialData?: Partial<TDocument>
  ): HydratedDocument<TDocument> {
    return base.new(initialData);
  } as unknown as ModelConstructor<TDocument>;
  Object.setPrototypeOf(ctor, base);
  return ctor;
}
