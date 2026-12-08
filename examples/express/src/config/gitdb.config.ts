import { GitDB, type GitDBDatabase, type ModelConstructor } from '@gitdb/client';
import {
  NOTE_COLLECTION,
  noteSchema,
  USER_COLLECTION,
  userSchema,
  type NoteDocument,
  type UserDocument,
} from '../models/index.js';
import type { EnvConfig } from './env.config.js';

export interface GitDBContext {
  config: EnvConfig;
  db: GitDB;
  database: GitDBDatabase;
  UserModel: ModelConstructor<UserDocument>;
  NoteModel: ModelConstructor<NoteDocument>;
  ensureSchemasSynced: () => Promise<void>;
}

export interface CreateGitDBContextOptions {
  fetchFn?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}

export function createGitDBContext(
  config: EnvConfig,
  options: CreateGitDBContextOptions = {}
): GitDBContext {
  const db = new GitDB({
    endpoint: config.gitdbUrl,
    apiKey: config.gitdbApiKey || 'replace_with_env_api_key',
    timeoutMs: options.timeoutMs ?? 15_000,
    fetchFn: options.fetchFn,
  });

  const database = db.useDb(config.gitdbDatabase);
  const UserModel = database.model(
    USER_COLLECTION,
    userSchema
  ) as unknown as ModelConstructor<UserDocument>;
  const NoteModel = database.model(
    NOTE_COLLECTION,
    noteSchema
  ) as unknown as ModelConstructor<NoteDocument>;

  let schemaSyncPromise: Promise<void> | null = null;
  let schemasSynced = false;

  const ensureSchemasSynced = async (): Promise<void> => {
    if (schemasSynced) return;
    if (!schemaSyncPromise) {
      schemaSyncPromise = database
        .syncSchemas({ strategy: 'update' })
        .then(() => {
          schemasSynced = true;
        })
        .finally(() => {
          schemaSyncPromise = null;
        });
    }
    await schemaSyncPromise;
  };

  return {
    config,
    db,
    database,
    UserModel,
    NoteModel,
    ensureSchemasSynced,
  };
}
