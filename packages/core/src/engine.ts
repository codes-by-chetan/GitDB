import {
  databaseCollectionPrefix,
  databaseCollectionsRoot,
  databaseDocumentPath,
  DEFAULT_DATABASE_NAME,
  generateObjectId,
  parseDatabaseDocumentPath,
  prepareUserPayload,
  SchemaValidationError,
  validateCollectionName,
  validateCreate,
  validateDatabaseName,
  validatePatch,
  validateReplace,
  type DocumentLayout,
  type ValidationResult,
} from '@gitdb/schema';
import type { SchemaRegistry } from './collections/schema-registry.js';
import { docLockKey, type KeyedAsyncLockManager } from './concurrency/doc-locks.js';
import { IdempotencyManager } from './concurrency/idempotency.js';
import type { RepoCommitCoordinator } from './concurrency/repo-coordinator.js';
import {
  NotFoundError,
  PreconditionFailedError,
  ProviderError,
  ValidationError,
} from './errors/domain-error.js';
import type {
  BatchCommitResult,
  CommitBatchOperation,
  CommitResult,
  ControlPlaneRepoProvider,
  DeleteResult,
  StorageProvider,
  StoredDocument,
  WritePrecondition,
} from './storage/provider.js';
import {
  createDefaultRepoDatabases,
  type RepoConfigFile,
  type RepoDatabasesFile,
  type RepoSettingsFile,
} from './storage/repo-files.js';

export interface DocumentResult {
  document: Record<string, unknown>;
  revision: string;
  path: string;
  commitSha?: string | undefined;
}

export interface ListDocumentsItem {
  _id: string;
  path: string;
  revision?: string | undefined;
}

export interface ListDocumentsResult {
  items: ListDocumentsItem[];
  nextCursor?: string | undefined;
  limit: number;
}

export interface DocumentCachePort {
  get(path: string, bypassCache?: boolean): StoredDocument | null | undefined;
  peekForHeadVerification?(path: string): StoredDocument | undefined;
  set(doc: StoredDocument): void;
  invalidate(path: string): void;
  peekRevision(path: string): string | undefined;
}

export interface BatchDocumentMutation {
  operation: CommitBatchOperation;
  docId?: string | undefined;
  document?: Record<string, unknown> | undefined;
  cacheDocument?: boolean | undefined;
}

export interface EngineHooks {
  onCommitObserved?:
    | ((result: { commitSha?: string | undefined; treeSha?: string | undefined }) => void)
    | undefined;
  getObservedCommitSha?: (() => string | undefined) | undefined;
  onRemoteHeadChanged?:
    | ((remoteCommitSha: string, signal?: AbortSignal) => Promise<void> | void)
    | undefined;
  dedupeRead?:
    (<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>) | undefined;
}

/**
 * Core storage-agnostic document orchestration and repository write coordination service.
 */
export class GitDBEngine {
  private provider: StorageProvider;
  private controlProvider?: ControlPlaneRepoProvider | undefined;
  private repoConfig: RepoConfigFile;
  private settings: RepoSettingsFile;
  private databases: RepoDatabasesFile;
  private readonly schemas: SchemaRegistry;
  private readonly locks: KeyedAsyncLockManager;
  private readonly coordinator: RepoCommitCoordinator;
  private readonly cache?: DocumentCachePort | undefined;
  private readonly idempotency: IdempotencyManager;
  private readonly hooks: EngineHooks;

  constructor(deps: {
    provider: StorageProvider;
    controlProvider?: ControlPlaneRepoProvider | undefined;
    repoConfig: RepoConfigFile;
    settings: RepoSettingsFile;
    databases?: RepoDatabasesFile | undefined;
    schemas: SchemaRegistry;
    locks: KeyedAsyncLockManager;
    coordinator: RepoCommitCoordinator;
    cache?: DocumentCachePort | undefined;
    idempotency?: IdempotencyManager | undefined;
    hooks?: EngineHooks | undefined;
  }) {
    this.provider = deps.provider;
    this.controlProvider = deps.controlProvider;
    this.repoConfig = deps.repoConfig;
    this.settings = deps.settings;
    this.databases = deps.databases ?? createDefaultRepoDatabases(true);
    this.schemas = deps.schemas;
    this.locks = deps.locks;
    this.coordinator = deps.coordinator;
    this.cache = deps.cache;
    this.idempotency = deps.idempotency ?? new IdempotencyManager();
    this.hooks = deps.hooks ?? {};
  }

  public getIdempotencyStats(): { entries: number; maxEntries: number; inFlight: number } {
    return this.idempotency.getStats();
  }

  public setProvider(provider: StorageProvider, controlProvider?: ControlPlaneRepoProvider): void {
    this.provider = provider;
    if (controlProvider) {
      this.controlProvider = controlProvider;
    }
  }

  public updateConfig(
    repoConfig: RepoConfigFile,
    settings: RepoSettingsFile,
    databases?: RepoDatabasesFile
  ): void {
    this.repoConfig = repoConfig;
    this.settings = settings;
    if (databases) {
      this.databases = databases;
    }
  }

  public getDatabases(): RepoDatabasesFile {
    return this.databases;
  }

  public isLegacyRootDatabase(database: string): boolean {
    if (database !== DEFAULT_DATABASE_NAME) {
      return false;
    }
    const entry = this.databases.databases[DEFAULT_DATABASE_NAME];
    return entry?.legacyRootLayout ?? true;
  }

  public getRepoConfig(): RepoConfigFile {
    return this.repoConfig;
  }

  public getSettings(): RepoSettingsFile {
    return this.settings;
  }

  private getLayout(): DocumentLayout {
    return this.repoConfig.documentLayout;
  }

  private getCollectionsRoot(): string {
    return this.repoConfig.collectionsRoot;
  }

  private getPayloadBounds(): { maxDepth: number; maxBytes: number } {
    return {
      maxDepth: this.settings.limits.maxNestingDepth,
      maxBytes: this.settings.limits.maxDocumentBytes,
    };
  }

  private validateDatabase(database?: string): string {
    const candidate = database ?? this.databases.defaultDatabase ?? DEFAULT_DATABASE_NAME;
    try {
      return validateDatabaseName(candidate);
    } catch (err) {
      if (err instanceof SchemaValidationError) {
        throw new ValidationError(err.message, { issues: err.issues }, err);
      }
      throw err;
    }
  }

  private validateCollection(collection: string): string {
    try {
      return validateCollectionName(collection);
    } catch (err) {
      if (err instanceof SchemaValidationError) {
        throw new ValidationError(err.message, { issues: err.issues }, err);
      }
      throw err;
    }
  }

  private derivePath(database: string, collection: string, id: string): string {
    try {
      return databaseDocumentPath(database, collection, id, this.getLayout(), {
        collectionsRoot: this.getCollectionsRoot(),
        legacyRoot: this.isLegacyRootDatabase(database),
      });
    } catch (err) {
      if (err instanceof SchemaValidationError) {
        throw new ValidationError(err.message, { issues: err.issues }, err);
      }
      throw err;
    }
  }

  public getDatabaseCollectionsRoot(database: string): string {
    const validDb = this.validateDatabase(database);
    return databaseCollectionsRoot(validDb, {
      collectionsRoot: this.getCollectionsRoot(),
      legacyRoot: this.isLegacyRootDatabase(validDb),
    });
  }

  private requireValid(result: ValidationResult): Record<string, unknown> {
    if (!result.valid) {
      throw new ValidationError('Document validation failed.', { issues: result.issues });
    }
    return result.value;
  }

  public async createDocument(
    collection: string,
    rawPayload: unknown,
    options: {
      database?: string | undefined;
      idempotencyKey?: string | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<DocumentResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    const schema = this.schemas.get(validCollection, validDb);
    const bounds = this.getPayloadBounds();
    const userFields = this.requireValid(validateCreate(schema, rawPayload, bounds));

    if (options.idempotencyKey) {
      let cleanRawPayload: Record<string, unknown>;
      try {
        cleanRawPayload = prepareUserPayload(rawPayload, {
          mode: 'create',
          maxDepth: bounds.maxDepth,
          maxBytes: bounds.maxBytes,
        });
      } catch {
        cleanRawPayload = userFields;
      }

      return this.idempotency.runCreate({
        idempotencyKey: options.idempotencyKey,
        database: validDb,
        collection: validCollection,
        payload: cleanRawPayload,
        allocateId: () => generateObjectId(),
        createWithId: (docId) =>
          this.executeCreate(validDb, validCollection, userFields, docId, options.signal),
        reconcileById: (docId) =>
          this.reconcileDocument(validCollection, docId, options.signal, validDb),
      });
    }

    return this.executeCreate(validDb, validCollection, userFields, generateObjectId(), options.signal);
  }

  private async executeCreate(
    database: string,
    collection: string,
    userFields: Record<string, unknown>,
    id: string,
    signal?: AbortSignal
  ): Promise<DocumentResult> {
    const nowIso = new Date().toISOString();
    const document: Record<string, unknown> = {
      _id: id,
      ...userFields,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const path = this.derivePath(database, collection, id);
    const targetPrefix =
      database === DEFAULT_DATABASE_NAME ? collection : `${database}/${collection}`;

    const committed = await this.coordinator.runExclusive(
      () =>
        this.provider.putDocument(
          path,
          document,
          { kind: 'absent' },
          { commitMessage: `gitdb: create ${targetPrefix}/${id}`, signal }
        ),
      signal
    );

    this.hooks.onCommitObserved?.({
      commitSha: committed.commitSha,
      treeSha: committed.treeSha,
    });
    this.cache?.set({
      id,
      path,
      revision: committed.revision,
      observedCommitSha: committed.commitSha,
      value: document,
    });

    return {
      document,
      revision: committed.revision,
      path,
      commitSha: committed.commitSha,
    };
  }

  /**
   * Executes an atomic multi-file commit via the active `StorageProvider` and synchronizes
   * clean-document LRU entries and observer hooks across all modified and deleted paths.
   */
  public async executeBatchDocuments(
    mutations: readonly BatchDocumentMutation[],
    options: { commitMessage: string; signal?: AbortSignal | undefined }
  ): Promise<BatchCommitResult> {
    if (!this.provider.applyBatch) {
      throw new ProviderError('Active storage provider does not support atomic batch commits.', {
        httpStatus: 501,
      });
    }
    const applyBatch = this.provider.applyBatch.bind(this.provider);
    const operations = mutations.map((m) => m.operation);
    const result = await this.coordinator.runExclusive(
      () =>
        applyBatch(operations, {
          commitMessage: options.commitMessage,
          signal: options.signal,
        }),
      options.signal
    );

    this.hooks.onCommitObserved?.({
      commitSha: result.commitSha,
      treeSha: result.treeSha,
    });

    for (const mut of mutations) {
      if (mut.operation.kind === 'delete') {
        this.cache?.invalidate(mut.operation.path);
      } else if (mut.cacheDocument !== false && mut.document && mut.docId) {
        const revision = result.revisions[mut.operation.path];
        if (revision) {
          this.cache?.set({
            id: mut.docId,
            path: mut.operation.path,
            revision,
            observedCommitSha: result.commitSha,
            value: mut.document,
          });
        }
      }
    }

    for (const deletedPath of result.deletedPaths) {
      this.cache?.invalidate(deletedPath);
    }

    return result;
  }

  /**
   * Checks whether an uncertain/timed-out write for a known ID actually persisted remotely.
   */
  public async reconcileDocument(
    collection: string,
    id: string,
    signal?: AbortSignal,
    database?: string
  ): Promise<DocumentResult | null> {
    const validDb = this.validateDatabase(database);
    const path = this.derivePath(validDb, this.validateCollection(collection), id);
    const stored = await this.provider.getDocument(path, signal);
    if (!stored) {
      this.cache?.invalidate(path);
      return null;
    }
    this.cache?.set(stored);
    return {
      document: stored.value,
      revision: stored.revision,
      path: stored.path,
      commitSha: stored.observedCommitSha,
    };
  }

  public async getDocument(
    collection: string,
    id: string,
    options: {
      database?: string | undefined;
      bypassCache?: boolean | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<DocumentResult | null> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    const path = this.derivePath(validDb, validCollection, id);

    let observedRemoteHeadSha: string | undefined;

    if (!options.bypassCache) {
      if (this.settings.cache.freshnessPolicy === 'verify-head') {
        const headCandidate = this.cache?.peekForHeadVerification?.(path);
        try {
          const head = await this.provider.getRepositoryHead(options.signal);
          observedRemoteHeadSha = head.commitSha;
          if (headCandidate?.observedCommitSha === head.commitSha) {
            return {
              document: headCandidate.value,
              revision: headCandidate.revision,
              path: headCandidate.path,
              commitSha: head.commitSha,
            };
          }
          if (headCandidate) {
            this.cache?.invalidate(path);
          }
          if (
            headCandidate?.observedCommitSha &&
            headCandidate.observedCommitSha !== head.commitSha
          ) {
            await this.hooks.onRemoteHeadChanged?.(head.commitSha, options.signal);
          }
        } catch {
          // If HEAD lookup cannot run, fall back cleanly to an upstream document fetch.
        }
      } else {
        const cached = this.cache?.get(path, false);
        if (cached) {
          return {
            document: cached.value,
            revision: cached.revision,
            path: cached.path,
            commitSha: cached.observedCommitSha,
          };
        }
      }
    }

    const fetchFn = async (): Promise<StoredDocument | null> => {
      const doc = await this.provider.getDocument(path, options.signal);
      if (doc) {
        const commitSha =
          doc.observedCommitSha ?? observedRemoteHeadSha ?? this.hooks.getObservedCommitSha?.();
        const tagged: StoredDocument = {
          ...doc,
          ...(commitSha ? { observedCommitSha: commitSha } : {}),
        };
        this.cache?.set(tagged);
        return tagged;
      }
      this.cache?.invalidate(path);
      return null;
    };

    const stored = this.hooks.dedupeRead
      ? await this.hooks.dedupeRead(path, fetchFn, options.signal)
      : await fetchFn();

    if (!stored) {
      return null;
    }

    return {
      document: stored.value,
      revision: stored.revision,
      path: stored.path,
      commitSha: stored.observedCommitSha,
    };
  }

  public async patchDocument(
    collection: string,
    id: string,
    rawPatch: unknown,
    options: {
      database?: string | undefined;
      expectedRevision?: string | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<DocumentResult> {
    return this.mutateDocument(collection, id, 'patch', rawPatch, options);
  }

  public async replaceDocument(
    collection: string,
    id: string,
    rawPayload: unknown,
    options: {
      database?: string | undefined;
      expectedRevision?: string | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<DocumentResult> {
    return this.mutateDocument(collection, id, 'put', rawPayload, options);
  }

  private async mutateDocument(
    collection: string,
    id: string,
    mode: 'patch' | 'put',
    rawPayload: unknown,
    options: {
      database?: string | undefined;
      expectedRevision?: string | undefined;
      signal?: AbortSignal | undefined;
    }
  ): Promise<DocumentResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    const path = this.derivePath(validDb, validCollection, id);

    if (this.settings.limits.requireIfMatch && !options.expectedRevision) {
      throw new PreconditionFailedError(
        'Revision precondition (If-Match) is required for document updates.'
      );
    }

    const schema = this.schemas.get(validCollection, validDb);
    const bounds = this.getPayloadBounds();

    // Validate caller payload upfront before acquiring lock/reading upstream.
    const validatedInput =
      mode === 'patch'
        ? this.requireValid(validatePatch(schema, rawPayload, { existingId: id, ...bounds }))
        : this.requireValid(validateReplace(schema, rawPayload, { existingId: id, ...bounds }));

    if (mode === 'patch' && Object.keys(validatedInput).length === 0) {
      throw new ValidationError('PATCH payload must include at least one updatable field.');
    }

    const lockKey = docLockKey(validDb, validCollection, id);
    const targetPrefix =
      validDb === DEFAULT_DATABASE_NAME ? validCollection : `${validDb}/${validCollection}`;
    return this.locks.withLock(
      lockKey,
      async () => {
        const current = await this.provider.getDocument(path, options.signal);
        if (!current) {
          this.cache?.invalidate(path);
          throw new NotFoundError(`Document "${id}" was not found in "${validCollection}".`);
        }

        if (options.expectedRevision && options.expectedRevision !== current.revision) {
          throw new PreconditionFailedError('Document revision does not match If-Match.', {
            expectedRevision: options.expectedRevision,
            currentRevision: current.revision,
          });
        }

        const existingValue = current.value;
        const createdAt =
          typeof existingValue['createdAt'] === 'string'
            ? existingValue['createdAt']
            : new Date().toISOString();

        let nextUserFields: Record<string, unknown>;
        if (mode === 'patch') {
          const mergedCandidate = { ...existingValue, ...validatedInput };
          delete mergedCandidate['_id'];
          delete mergedCandidate['createdAt'];
          delete mergedCandidate['updatedAt'];
          nextUserFields = this.requireValid(
            validateReplace(schema, mergedCandidate, { existingId: id, ...bounds })
          );
        } else {
          nextUserFields = validatedInput;
        }

        const nextDoc: Record<string, unknown> = {
          _id: id,
          ...nextUserFields,
          createdAt,
          updatedAt: new Date().toISOString(),
        };

        const committed = await this.coordinator.runExclusive(
          () =>
            this.provider.putDocument(
              path,
              nextDoc,
              { kind: 'revision', revision: current.revision },
              { commitMessage: `gitdb: ${mode} ${targetPrefix}/${id}`, signal: options.signal }
            ),
          options.signal
        );

        this.hooks.onCommitObserved?.({
          commitSha: committed.commitSha,
          treeSha: committed.treeSha,
        });
        this.cache?.set({
          id,
          path,
          revision: committed.revision,
          observedCommitSha: committed.commitSha,
          value: nextDoc,
        });

        return {
          document: nextDoc,
          revision: committed.revision,
          path,
          commitSha: committed.commitSha,
        };
      },
      {
        timeoutMs: this.settings.timeouts.lockWaitTimeoutMs,
        signal: options.signal,
      }
    );
  }

  public async deleteDocument(
    collection: string,
    id: string,
    options: {
      database?: string | undefined;
      expectedRevision?: string | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<DeleteResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    const path = this.derivePath(validDb, validCollection, id);

    if (this.settings.limits.requireIfMatch && !options.expectedRevision) {
      throw new PreconditionFailedError(
        'Revision precondition (If-Match) is required for document deletion.'
      );
    }

    const lockKey = docLockKey(validDb, validCollection, id);
    const targetPrefix =
      validDb === DEFAULT_DATABASE_NAME ? validCollection : `${validDb}/${validCollection}`;
    return this.locks.withLock(
      lockKey,
      async () => {
        const current = await this.provider.getDocument(path, options.signal);
        if (!current) {
          this.cache?.invalidate(path);
          throw new NotFoundError(`Document "${id}" was not found in "${validCollection}".`);
        }

        if (options.expectedRevision && options.expectedRevision !== current.revision) {
          throw new PreconditionFailedError('Document revision does not match If-Match.', {
            expectedRevision: options.expectedRevision,
            currentRevision: current.revision,
          });
        }

        const deleted = await this.coordinator.runExclusive(
          () =>
            this.provider.deleteDocument(path, current.revision, {
              commitMessage: `gitdb: delete ${targetPrefix}/${id}`,
              signal: options.signal,
            }),
          options.signal
        );

        this.cache?.invalidate(path);
        this.hooks.onCommitObserved?.({
          commitSha: deleted.commitSha,
          treeSha: deleted.treeSha,
        });
        return deleted;
      },
      {
        timeoutMs: this.settings.timeouts.lockWaitTimeoutMs,
        signal: options.signal,
      }
    );
  }

  public async listDocuments(
    collection: string,
    options: {
      database?: string | undefined;
      cursor?: string | undefined;
      limit?: number | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<ListDocumentsResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    const maxLimit = this.settings.limits.maxListLimit;
    const defaultLimit = this.settings.limits.defaultListLimit;
    const limit = Math.max(1, Math.min(options.limit ?? defaultLimit, maxLimit));

    const prefix = databaseCollectionPrefix(validDb, validCollection, {
      collectionsRoot: this.getCollectionsRoot(),
      legacyRoot: this.isLegacyRootDatabase(validDb),
    });
    const res = await this.provider.listPaths(prefix, options.cursor, limit, options.signal);

    const items: ListDocumentsItem[] = [];
    for (const p of res.paths) {
      const parsed = parseDatabaseDocumentPath(p, this.getLayout(), {
        collectionsRoot: this.getCollectionsRoot(),
        allowLegacyDefaultRoot: this.isLegacyRootDatabase(validDb),
      });
      if (!parsed || parsed.database !== validDb || parsed.collection !== validCollection) {
        continue;
      }
      const rev = this.cache?.peekRevision(p);
      items.push({
        _id: parsed.id,
        path: p,
        ...(rev !== undefined ? { revision: rev } : {}),
      });
    }

    return {
      items,
      ...(res.nextCursor !== undefined ? { nextCursor: res.nextCursor } : {}),
      limit,
    };
  }

  /**
   * Serializes `.gitdb/*` control-plane writes through the same repository commit coordinator.
   */
  public async mutateControlFile(
    path: string,
    content: string,
    precondition: WritePrecondition,
    options: { commitMessage?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<CommitResult> {
    if (!this.controlProvider) {
      throw new ValidationError('Control-plane repository provider is not configured.');
    }
    const controlProvider = this.controlProvider;
    const res = await this.coordinator.runExclusive(
      () =>
        controlProvider.writeControlFile(path, content, precondition, {
          commitMessage: options.commitMessage ?? `gitdb: update ${path}`,
          signal: options.signal,
        }),
      options.signal
    );
    this.hooks.onCommitObserved?.({ commitSha: res.commitSha, treeSha: res.treeSha });
    return res;
  }
}
