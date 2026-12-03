import { Schema, validateCollectionName, type SerializedSchema } from '@gitdb/schema';
import { GitDBHttpClient, type GitDBHttpOptions } from './http.js';
import { Model, type InferSchemaType } from './model.js';

export type GitDBClientConfig = GitDBHttpOptions;

export interface RemoteCollectionSummary {
  name: string;
  hasSchema: boolean;
}

/**
 * Mongoose-inspired HTTP client SDK communicating strictly with a self-hosted GitDB server.
 *
 * SECURITY NOTICE: Keep `@gitdb/client` and privileged `GITDB_API_KEY` secrets on trusted
 * server/backend tiers (Next.js Route Handlers, Express/Fastify backends, CLI workers). Do NOT
 * embed write/admin API keys directly in public browser bundles.
 */
export class GitDB {
  private readonly http: GitDBHttpClient;
  private readonly models = new Map<string, Model<Record<string, unknown>>>();

  constructor(config: GitDBClientConfig) {
    this.http = new GitDBHttpClient(config);
  }

  public model<TSchema extends Schema>(
    collectionName: string,
    schema: TSchema
  ): Model<InferSchemaType<TSchema>> {
    const validName = validateCollectionName(collectionName);
    const model = new Model<InferSchemaType<TSchema>>(validName, schema, this.http);
    this.models.set(validName, model);
    return model;
  }

  public async listCollections(signal?: AbortSignal): Promise<RemoteCollectionSummary[]> {
    const res = await this.http.request<{ collections: RemoteCollectionSummary[] }>(
      '/api/v1/collections',
      { method: 'GET', signal }
    );
    return res.data.collections;
  }

  public async getCollectionSchema(
    collectionName: string,
    signal?: AbortSignal
  ): Promise<SerializedSchema> {
    const validName = validateCollectionName(collectionName);
    const res = await this.http.request<{ collection: string; schema: SerializedSchema }>(
      `/api/v1/collections/${encodeURIComponent(validName)}/schema`,
      { method: 'GET', signal }
    );
    return res.data.schema;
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
