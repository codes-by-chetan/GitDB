import {
  DEFAULT_DATABASE_NAME,
  Schema,
  validateCollectionName,
  validateDatabaseName,
  type SerializedSchema,
} from '@gitdb/schema';
import { GitDBHttpClient, type GitDBHttpOptions } from './http.js';
import {
  createConstructableModel,
  type InferSchemaType,
  type Model,
  type ModelConstructor,
  type SyncSchemaOptions,
  type SyncSchemaResult,
} from './model.js';

export type GitDBClientConfig = GitDBHttpOptions;

export interface RemoteCollectionSummary {
  name: string;
  hasSchema: boolean;
}

export interface RemoteDatabaseSummary {
  name: string;
  createdAt: string | null;
  legacyRootLayout: boolean;
}

export interface SyncSchemasSummary {
  database: string;
  results: SyncSchemaResult[];
  created: string[];
  updated: string[];
  unchanged: string[];
  drift: string[];
}

/**
 * Logical database handle bound to a shared `GitDBHttpClient` transport.
 */
export class GitDBDatabase {
  public readonly name: string;
  private readonly http: GitDBHttpClient;
  private readonly models = new Map<string, Model<Record<string, unknown>>>();

  constructor(name: string, http: GitDBHttpClient) {
    this.name = validateDatabaseName(name);
    this.http = http;
  }

  public model<TSchema extends Schema>(
    collectionName: string,
    schema: TSchema
  ): ModelConstructor<InferSchemaType<TSchema>> {
    const validName = validateCollectionName(collectionName);
    const model = createConstructableModel<InferSchemaType<TSchema>>(
      validName,
      schema,
      this.http,
      this.name
    );
    this.models.set(validName, model);
    return model;
  }

  public async listCollections(signal?: AbortSignal): Promise<RemoteCollectionSummary[]> {
    const path =
      this.name === DEFAULT_DATABASE_NAME
        ? '/api/v1/collections'
        : `/api/v1/databases/${encodeURIComponent(this.name)}/collections`;
    const res = await this.http.request<{ collections: RemoteCollectionSummary[] }>(path, {
      method: 'GET',
      signal,
    });
    return res.data.collections;
  }

  public async getCollectionSchema(
    collectionName: string,
    signal?: AbortSignal
  ): Promise<SerializedSchema> {
    const validName = validateCollectionName(collectionName);
    const path =
      this.name === DEFAULT_DATABASE_NAME
        ? `/api/v1/collections/${encodeURIComponent(validName)}/schema`
        : `/api/v1/databases/${encodeURIComponent(this.name)}/collections/${encodeURIComponent(validName)}/schema`;
    const res = await this.http.request<{ collection: string; schema: SerializedSchema }>(path, {
      method: 'GET',
      signal,
    });
    return res.data.schema;
  }

  public async syncSchemas(options: SyncSchemaOptions = {}): Promise<SyncSchemasSummary> {
    const results: SyncSchemaResult[] = [];
    const created: string[] = [];
    const updated: string[] = [];
    const unchanged: string[] = [];
    const drift: string[] = [];

    const orderedNames = Array.from(this.models.keys()).sort();
    for (const colName of orderedNames) {
      const model = this.models.get(colName)!;
      const synced = await model.syncSchema(options);
      results.push(synced);
      if (synced.status === 'created') created.push(colName);
      else if (synced.status === 'updated') updated.push(colName);
      else unchanged.push(colName);
      if (synced.drifted) drift.push(colName);
    }

    return {
      database: this.name,
      results,
      created,
      updated,
      unchanged,
      drift,
    };
  }
}

/**
 * Mongoose-inspired HTTP client SDK communicating strictly with a self-hosted GitDB server.
 *
 * SECURITY NOTICE: Keep `@gitdb/client` and privileged `GITDB_API_KEY` secrets on trusted
 * server/backend tiers (Next.js Route Handlers, Express/Fastify backends, CLI workers). Do NOT
 * embed write/admin API keys directly in public browser bundles.
 */
export class GitDB {
  public readonly database: string;
  private readonly http: GitDBHttpClient;
  private readonly databaseHandles = new Map<string, GitDBDatabase>();

  constructor(config: GitDBClientConfig) {
    this.database = validateDatabaseName(config.database ?? DEFAULT_DATABASE_NAME);
    this.http = new GitDBHttpClient(config);
  }

  /**
   * Returns a scoped database handle sharing the same HTTP connection & API key.
   */
  public useDb(databaseName: string): GitDBDatabase {
    const validDb = validateDatabaseName(databaseName);
    let handle = this.databaseHandles.get(validDb);
    if (!handle) {
      handle = new GitDBDatabase(validDb, this.http);
      this.databaseHandles.set(validDb, handle);
    }
    return handle;
  }

  /**
   * MongoDB-style alias for `useDb(databaseName)`.
   */
  public db(databaseName: string): GitDBDatabase {
    return this.useDb(databaseName);
  }

  public model<TSchema extends Schema>(
    collectionName: string,
    schema: TSchema
  ): ModelConstructor<InferSchemaType<TSchema>> {
    return this.useDb(this.database).model(collectionName, schema);
  }

  public async listDatabases(signal?: AbortSignal): Promise<RemoteDatabaseSummary[]> {
    const res = await this.http.request<{ databases: RemoteDatabaseSummary[] }>(
      '/api/v1/databases',
      {
        method: 'GET',
        signal,
      }
    );
    return res.data.databases;
  }

  public async listCollections(signal?: AbortSignal): Promise<RemoteCollectionSummary[]> {
    return this.useDb(this.database).listCollections(signal);
  }

  public async getCollectionSchema(
    collectionName: string,
    signal?: AbortSignal
  ): Promise<SerializedSchema> {
    return this.useDb(this.database).getCollectionSchema(collectionName, signal);
  }

  public async syncSchemas(options: SyncSchemaOptions = {}): Promise<SyncSchemasSummary> {
    return this.useDb(this.database).syncSchemas(options);
  }

  public async healthReady(
    signal?: AbortSignal
  ): Promise<{ lifecycleState: string; repository: string | null; branch: string | null }> {
    const res = await this.http.request<{
      lifecycleState: string;
      repository: string | null;
      branch: string | null;
    }>('/health/ready', { method: 'GET', signal });
    return res.data;
  }
}
