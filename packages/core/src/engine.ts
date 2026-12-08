import {
  databaseCollectionPrefix,
  databaseCollectionsRoot,
  databaseDocumentPath,
  DEFAULT_DATABASE_NAME,
  generateObjectId,
  isValidObjectId,
  parseDatabaseDocumentPath,
  prepareUserPayload,
  SchemaValidationError,
  uniqueIndexMarkerPath,
  validateCollectionName,
  validateCreate,
  validateDatabaseName,
  validatePatch,
  validateReplace,
  type DocumentLayout,
  type Schema,
  type ValidationIssue,
  type ValidationResult,
} from '@gitdb/schema';
import type { SchemaRegistry } from './collections/schema-registry.js';
import { docLockKey, uniqueLockKey, type KeyedAsyncLockManager } from './concurrency/doc-locks.js';
import { IdempotencyManager } from './concurrency/idempotency.js';
import type { RepoCommitCoordinator } from './concurrency/repo-coordinator.js';
import {
  ConflictError,
  InvalidReferenceError,
  NotFoundError,
  PreconditionFailedError,
  ProviderError,
  UniqueConstraintError,
  ValidationError,
} from './errors/domain-error.js';
import {
  buildDeleteBatchMutations,
  DEFAULT_REVERSE_REF_PAGE_SIZE,
  discoverBatchDeletePlan,
  extractDocumentRefs,
  loadReverseReferencesForParent,
  makeSourceKey,
  parseSourceKey,
  populateDocumentBatch,
  stageReverseReferenceMutations,
  type DeletePlannerContext,
  type ExtractedDocumentRef,
  type FieldProjectionInput,
  type PopulateInput,
  type ReverseReferenceDelta,
} from './relations/index.js';
import {
  checkUniqueDuplicatesInCollection,
  rebuildCollectionUniqueIndexes,
  type DuplicateScanResult,
  type IndexRebuildResult,
} from './indexes/rebuild.js';
import {
  DEFAULT_SECONDARY_BUCKET_PAGE_SIZE,
  deriveSecondaryTargetsForDocument,
  matchSchemaIndex,
  querySecondaryBucket,
  stageSecondaryIndexMutations,
  type DerivedSecondaryTarget,
} from './indexes/secondary-index.js';
import {
  canonicalIndexKey,
  deriveUniqueTargetsForDocument,
  type DerivedUniqueTarget,
} from './indexes/unique-keys.js';
import {
  applyMongoUpdate,
  deriveUpsertSeedFields,
  executeQueryPlan,
  parseMongoFilter,
  parseMongoUpdate,
  type CountQueryResult,
  type FindQueryResult,
  type ParsedMongoUpdate,
  type QueryPlannerContext,
} from './query/index.js';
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
  type SchemaGovernanceMode,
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
    ((remoteCommitSha: string, signal?: AbortSignal) => Promise<void> | void) | undefined;
  dedupeRead?:
    (<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>) | undefined;
}

export interface CollectionSchemaAuditResult {
  database: string;
  collection: string;
  hasSchema: boolean;
  schemaMode: SchemaGovernanceMode;
  scanned: number;
  validCount: number;
  invalidCount: number;
  truncated: boolean;
  nextCursor?: string | undefined;
  invalidSamples: Array<{ _id: string; issues: readonly ValidationIssue[] }>;
}

export interface UniqueLookupResult extends DocumentResult {
  indexName: string;
}

export interface IndexedLookupResult {
  database: string;
  collection: string;
  indexed: true;
  indexName: string;
  indexType: 'unique' | 'secondary';
  items: DocumentResult[];
  totalCount: number;
  nextCursor?: string | undefined;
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
  private readonly secondaryBucketPageSize: number;
  private readonly reverseRefPageSize: number;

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
    secondaryBucketPageSize?: number | undefined;
    reverseRefPageSize?: number | undefined;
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
    this.secondaryBucketPageSize = Math.max(
      1,
      deps.secondaryBucketPageSize ?? DEFAULT_SECONDARY_BUCKET_PAGE_SIZE
    );
    this.reverseRefPageSize = Math.max(1, deps.reverseRefPageSize ?? DEFAULT_REVERSE_REF_PAGE_SIZE);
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

  public getEffectiveSchemaMode(database?: string): SchemaGovernanceMode {
    const validDb = this.validateDatabase(database);
    return (
      this.databases.databases[validDb]?.schemaMode ?? this.settings.limits.schemaMode ?? 'flex'
    );
  }

  private assertSchemaPresentIfStrict(database: string, collection: string): void {
    const schema = this.schemas.get(collection, database);
    if (!schema && this.getEffectiveSchemaMode(database) === 'strict') {
      throw new ValidationError(
        `SCHEMA_REQUIRED: Collection "${collection}" in database "${database}" requires a registered schema under strict schemaMode.`,
        {
          code: 'SCHEMA_REQUIRED',
          database,
          collection,
        }
      );
    }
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

  public getSchema(collection: string, database?: string): Schema | undefined {
    const validDb = this.validateDatabase(database);
    const validCollection = this.validateCollection(collection);
    return this.schemas.get(validCollection, validDb);
  }

  public async checkUniqueDuplicates(
    collection: string,
    schema: Schema,
    options: {
      database?: string | undefined;
      throwOnDuplicates?: boolean | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<DuplicateScanResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    return checkUniqueDuplicatesInCollection(this, {
      database: validDb,
      collection: validCollection,
      schema,
      throwOnDuplicates: options.throwOnDuplicates,
      signal: options.signal,
    });
  }

  public async rebuildUniqueIndexes(
    collection: string,
    options: {
      database?: string | undefined;
      schema?: Schema | undefined;
      dryRun?: boolean | undefined;
      secondaryPageSize?: number | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<IndexRebuildResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = validateCollectionName(collection);
    return rebuildCollectionUniqueIndexes(this, this.provider, {
      database: validDb,
      collection: validCollection,
      schema: options.schema,
      locks: this.locks,
      dryRun: options.dryRun,
      secondaryPageSize: options.secondaryPageSize ?? this.secondaryBucketPageSize,
      signal: options.signal,
    });
  }

  private async mapUniqueConflictError(
    err: unknown,
    database: string,
    collection: string,
    docPath: string,
    targets: readonly DerivedUniqueTarget[],
    signal?: AbortSignal
  ): Promise<never> {
    const isConflict =
      err instanceof ConflictError ||
      (err instanceof Error && (err as { code?: unknown }).code === 'CONFLICT');
    if (!isConflict || targets.length === 0) {
      throw err;
    }

    let conflictTarget = targets.find((t) => err.message.includes(t.markerPath));
    let existingId: string | undefined;

    if (!conflictTarget && !(docPath !== '' && err.message.includes(docPath))) {
      for (const candidate of targets) {
        const existing = await this.provider
          .getDocument(candidate.markerPath, signal)
          .catch(() => null);
        if (existing) {
          conflictTarget = candidate;
          if (typeof existing.value['docId'] === 'string') {
            existingId = existing.value['docId'];
          }
          break;
        }
      }
    }

    if (!conflictTarget) {
      throw err;
    }

    if (existingId === undefined) {
      const existing = await this.provider
        .getDocument(conflictTarget.markerPath, signal)
        .catch(() => null);
      if (existing && typeof existing.value['docId'] === 'string') {
        existingId = existing.value['docId'];
      }
    }

    const fields = Object.keys(conflictTarget.index.fields);
    throw new UniqueConstraintError(
      `Unique constraint violation on "${collection}" (${fields.join(', ')}) for index "${conflictTarget.index.name}".`,
      {
        collection,
        database,
        indexName: conflictTarget.index.name,
        fields,
        ...(existingId !== undefined ? { existingId } : {}),
      },
      err
    );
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
    this.assertSchemaPresentIfStrict(validDb, validCollection);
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

    return this.executeCreate(
      validDb,
      validCollection,
      userFields,
      generateObjectId(),
      options.signal
    );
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
    const schema = this.schemas.get(collection, database);
    const uniqueTargets = deriveUniqueTargetsForDocument(
      database,
      collection,
      schema,
      document,
      id,
      nowIso
    );
    const secTargets = deriveSecondaryTargetsForDocument(
      database,
      collection,
      schema,
      document,
      id,
      nowIso
    );
    const refTargets = extractDocumentRefs(database, collection, schema, document);
    const lockKeys = [
      docLockKey(database, collection, id),
      ...refTargets.flatMap((t) => [
        docLockKey(t.targetDatabase, t.targetCollection, t.parentId),
        t.lockKey,
      ]),
      ...secTargets.map((t) => t.lockKey),
      ...uniqueTargets.map((t) => t.lockKey),
    ];

    return this.locks.withLocks(lockKeys, async () => {
      if (uniqueTargets.length === 0 && secTargets.length === 0 && refTargets.length === 0) {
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

      await this.assertParentReferencesExist(database, collection, refTargets, { signal });

      const secOps =
        secTargets.length > 0
          ? await stageSecondaryIndexMutations(this.provider, {
              additions: secTargets,
              removals: [],
              pageSize: this.secondaryBucketPageSize,
              signal,
            })
          : [];

      const revDeltas: ReverseReferenceDelta[] = refTargets.map((t) => ({
        targetDatabase: t.targetDatabase,
        targetCollection: t.targetCollection,
        parentId: t.parentId,
        sourceKey: t.sourceKey,
        addChildId: id,
      }));
      const revOps =
        revDeltas.length > 0
          ? await stageReverseReferenceMutations(this.provider, revDeltas, {
              pageSize: this.reverseRefPageSize,
              signal,
            })
          : [];

      const mutations: BatchDocumentMutation[] = [
        {
          docId: id,
          document,
          cacheDocument: true,
          operation: {
            kind: 'put',
            path,
            content: document,
            precondition: { kind: 'absent' },
          },
        },
        ...uniqueTargets.map((target): BatchDocumentMutation => ({
          docId: target.keyHash,
          document: { ...target.markerPayload },
          cacheDocument: true,
          operation: {
            kind: 'put',
            path: target.markerPath,
            content: { ...target.markerPayload },
            precondition: { kind: 'absent' },
          },
        })),
        ...secOps.map((op): BatchDocumentMutation => ({
          cacheDocument: false,
          operation: op,
        })),
        ...revOps.map((op): BatchDocumentMutation => ({
          cacheDocument: false,
          operation: op,
        })),
      ];

      let batchResult: BatchCommitResult;
      try {
        batchResult = await this.executeBatchDocuments(mutations, {
          commitMessage: `gitdb: create ${targetPrefix}/${id}`,
          signal,
        });
      } catch (err) {
        return this.mapUniqueConflictError(err, database, collection, path, uniqueTargets, signal);
      }

      return {
        document,
        revision: batchResult.revisions[path] ?? '',
        path,
        commitSha: batchResult.commitSha,
      };
    });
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

  private async readPathCached(
    path: string,
    options: {
      bypassCache?: boolean | undefined;
      onUpstreamRead?: (() => void) | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<StoredDocument | null> {
    let observedRemoteHeadSha: string | undefined;

    if (!options.bypassCache) {
      if (this.settings.cache.freshnessPolicy === 'verify-head') {
        const headCandidate = this.cache?.peekForHeadVerification?.(path);
        try {
          options.onUpstreamRead?.();
          const head = await this.provider.getRepositoryHead(options.signal);
          observedRemoteHeadSha = head.commitSha;
          if (headCandidate?.observedCommitSha === head.commitSha) {
            return headCandidate;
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
          return cached;
        }
      }
    }

    const fetchFn = async (): Promise<StoredDocument | null> => {
      options.onUpstreamRead?.();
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

    return this.hooks.dedupeRead ? this.hooks.dedupeRead(path, fetchFn, options.signal) : fetchFn();
  }

  /**
   * Hydrates declared single-hop `ref` fields across a batch of documents while enforcing
   * target-collection RBAC authorization, unique-ID caps, and `select` projections.
   */
  public async populateRecords(
    database: string,
    collection: string,
    records: readonly DocumentResult[],
    options: {
      populate?: PopulateInput | undefined;
      authorizePopulateTarget?:
        ((target: { database: string; collection: string }) => Promise<void> | void) | undefined;
      bypassCache?: boolean | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<DocumentResult[]> {
    if (options.populate === undefined) {
      return [...records];
    }
    const schema = this.schemas.get(collection, database);
    return populateDocumentBatch({
      database,
      collection,
      schema,
      records,
      populate: options.populate,
      maxPopulateIds: this.settings.limits.maxPopulateIds ?? 50,
      bypassCache: options.bypassCache,
      signal: options.signal,
      authorizeTarget: options.authorizePopulateTarget,
      fetchTargetDocument: (target) =>
        this.getDocument(target.collection, target.id, {
          database: target.database,
          bypassCache: target.bypassCache,
          signal: target.signal,
        }),
    });
  }

  public async getDocument(
    collection: string,
    id: string,
    options: {
      database?: string | undefined;
      bypassCache?: boolean | undefined;
      populate?: PopulateInput | undefined;
      authorizePopulateTarget?:
        ((target: { database: string; collection: string }) => Promise<void> | void) | undefined;
      onUpstreamRead?: (() => void) | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<DocumentResult | null> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);
    const path = this.derivePath(validDb, validCollection, id);

    const stored = await this.readPathCached(path, options);
    if (!stored) {
      if (options.populate !== undefined) {
        await this.populateRecords(validDb, validCollection, [], {
          populate: options.populate,
          authorizePopulateTarget: options.authorizePopulateTarget,
          bypassCache: options.bypassCache,
          signal: options.signal,
        });
      }
      return null;
    }

    const base: DocumentResult = {
      document: stored.value,
      revision: stored.revision,
      path: stored.path,
      commitSha: stored.observedCommitSha,
    };
    if (options.populate === undefined) {
      return base;
    }
    const populated = await this.populateRecords(validDb, validCollection, [base], {
      populate: options.populate,
      authorizePopulateTarget: options.authorizePopulateTarget,
      bypassCache: options.bypassCache,
      signal: options.signal,
    });
    return populated[0] ?? base;
  }

  /**
   * Resolves a document in `O(1)` time by exact unique index key (`schema.getUniqueIndexes()`),
   * honoring bounded cache policies (<= 2 GETs cold, 0 GETs cached) and self-healing stale markers.
   */
  public async findByUniqueKey(
    collection: string,
    keyFields: Record<string, unknown>,
    options: {
      database?: string | undefined;
      bypassCache?: boolean | undefined;
      populate?: PopulateInput | undefined;
      authorizePopulateTarget?:
        ((target: { database: string; collection: string }) => Promise<void> | void) | undefined;
      onUpstreamRead?: (() => void) | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<UniqueLookupResult | null> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);

    const schema = this.schemas.get(validCollection, validDb);
    if (!schema) {
      throw new ValidationError(
        `Collection "${validCollection}" in database "${validDb}" has no registered schema.`
      );
    }

    if (options.populate !== undefined) {
      await this.populateRecords(validDb, validCollection, [], {
        populate: options.populate,
        authorizePopulateTarget: options.authorizePopulateTarget,
        bypassCache: options.bypassCache,
        signal: options.signal,
      });
    }

    const matchedIdx = matchSchemaIndex(schema, keyFields, true);
    if (!matchedIdx) {
      throw new ValidationError(
        `No unique index in "${validCollection}" matches fields (${Object.keys(keyFields).join(', ')}).`
      );
    }

    const canonical = canonicalIndexKey(keyFields, matchedIdx);
    if (!canonical) {
      return null;
    }

    const markerPath = uniqueIndexMarkerPath(
      validDb,
      validCollection,
      matchedIdx.name,
      canonical.keyHash
    );
    const markerDoc = await this.readPathCached(markerPath, options);
    if (!markerDoc) {
      return null;
    }

    const docId = typeof markerDoc.value['docId'] === 'string' ? markerDoc.value['docId'] : null;
    const fetchedDoc = docId
      ? await this.getDocument(validCollection, docId, {
          database: validDb,
          bypassCache: options.bypassCache,
          onUpstreamRead: options.onUpstreamRead,
          signal: options.signal,
        })
      : null;

    const currentKey = fetchedDoc ? canonicalIndexKey(fetchedDoc.document, matchedIdx) : null;
    if (fetchedDoc && currentKey?.keyHash === canonical.keyHash) {
      const resolved =
        options.populate !== undefined
          ? ((await this.populateRecords(validDb, validCollection, [fetchedDoc], options))[0] ??
            fetchedDoc)
          : fetchedDoc;
      return {
        ...resolved,
        indexName: matchedIdx.name,
      };
    }

    const lockKeys = [
      ...(docId ? [docLockKey(validDb, validCollection, docId)] : []),
      uniqueLockKey(validDb, validCollection, matchedIdx.name, canonical.keyHash),
    ];
    return this.locks.withLocks(lockKeys, async () => {
      const freshMarker = await this.provider.getDocument(markerPath, options.signal);
      if (!freshMarker) {
        this.cache?.invalidate(markerPath);
        return null;
      }
      const freshDocId =
        typeof freshMarker.value['docId'] === 'string' ? freshMarker.value['docId'] : null;
      const freshDoc = freshDocId
        ? await this.getDocument(validCollection, freshDocId, {
            database: validDb,
            bypassCache: true,
            signal: options.signal,
          })
        : null;
      const freshKey = freshDoc ? canonicalIndexKey(freshDoc.document, matchedIdx) : null;
      if (freshDoc && freshKey?.keyHash === canonical.keyHash) {
        this.cache?.set(freshMarker);
        const resolved =
          options.populate !== undefined
            ? ((await this.populateRecords(validDb, validCollection, [freshDoc], options))[0] ??
              freshDoc)
            : freshDoc;
        return {
          ...resolved,
          indexName: matchedIdx.name,
        };
      }

      if (this.provider.applyBatch) {
        await this.executeBatchDocuments(
          [
            {
              cacheDocument: false,
              operation: {
                kind: 'delete',
                path: markerPath,
                expectedRevision: freshMarker.revision,
                allowMissing: true,
              },
            },
          ],
          {
            commitMessage: `gitdb: heal stale unique marker ${validCollection}/${matchedIdx.name}`,
            signal: options.signal,
          }
        );
      } else {
        await this.coordinator.runExclusive(
          () =>
            this.provider.deleteDocument(markerPath, freshMarker.revision, {
              commitMessage: `gitdb: heal stale unique marker ${validCollection}/${matchedIdx.name}`,
              signal: options.signal,
            }),
          options.signal
        );
        this.cache?.invalidate(markerPath);
      }
      return null;
    });
  }

  /**
   * Resolves exact equality lookups using a declared unique or secondary index without
   * falling back to `O(N)` collection scans.
   */
  public async lookupDocuments(
    collection: string,
    options: {
      database?: string | undefined;
      filter: Record<string, unknown>;
      uniqueOnly?: boolean | undefined;
      cursor?: string | undefined;
      limit?: number | undefined;
      bypassCache?: boolean | undefined;
      populate?: PopulateInput | undefined;
      authorizePopulateTarget?:
        ((target: { database: string; collection: string }) => Promise<void> | void) | undefined;
      signal?: AbortSignal | undefined;
    }
  ): Promise<IndexedLookupResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);

    const schema = this.schemas.get(validCollection, validDb);
    if (!schema) {
      throw new ValidationError(
        `Collection "${validCollection}" in database "${validDb}" has no registered schema.`
      );
    }

    if (options.populate !== undefined) {
      await this.populateRecords(validDb, validCollection, [], {
        populate: options.populate,
        authorizePopulateTarget: options.authorizePopulateTarget,
        bypassCache: options.bypassCache,
        signal: options.signal,
      });
    }

    const matchedIdx = matchSchemaIndex(schema, options.filter, Boolean(options.uniqueOnly));
    if (!matchedIdx) {
      throw new ValidationError(
        `No ${options.uniqueOnly ? 'unique ' : ''}index in "${validCollection}" matches filter fields (${Object.keys(options.filter).join(', ')}).`
      );
    }

    if (matchedIdx.unique) {
      const hit = await this.findByUniqueKey(validCollection, options.filter, {
        database: validDb,
        bypassCache: options.bypassCache,
        populate: options.populate,
        authorizePopulateTarget: options.authorizePopulateTarget,
        signal: options.signal,
      });
      return {
        database: validDb,
        collection: validCollection,
        indexed: true,
        indexName: matchedIdx.name,
        indexType: 'unique',
        items: hit
          ? [
              {
                document: hit.document,
                revision: hit.revision,
                path: hit.path,
                ...(hit.commitSha !== undefined ? { commitSha: hit.commitSha } : {}),
              },
            ]
          : [],
        totalCount: hit ? 1 : 0,
      };
    }

    const canonical = canonicalIndexKey(options.filter, matchedIdx);
    if (!canonical) {
      return {
        database: validDb,
        collection: validCollection,
        indexed: true,
        indexName: matchedIdx.name,
        indexType: 'secondary',
        items: [],
        totalCount: 0,
      };
    }

    const maxLimit = this.settings.limits.maxListLimit;
    const defaultLimit = this.settings.limits.defaultListLimit;
    const limit = Math.max(1, Math.min(options.limit ?? defaultLimit, maxLimit));

    const bucketPage = await querySecondaryBucket(this.provider, {
      database: validDb,
      collection: validCollection,
      indexName: matchedIdx.name,
      keyHash: canonical.keyHash,
      cursor: options.cursor,
      limit,
      signal: options.signal,
    });

    const docs: DocumentResult[] = [];
    for (let i = 0; i < bucketPage.items.length; i += 6) {
      const slice = bucketPage.items.slice(i, i + 6);
      const loaded = await Promise.all(
        slice.map((entry) =>
          this.getDocument(validCollection, entry._id, {
            database: validDb,
            bypassCache: options.bypassCache,
            signal: options.signal,
          })
        )
      );
      for (const doc of loaded) {
        if (!doc) continue;
        const docKey = canonicalIndexKey(doc.document, matchedIdx);
        if (docKey?.keyHash === canonical.keyHash) {
          docs.push(doc);
        }
      }
    }

    const items =
      options.populate !== undefined
        ? await this.populateRecords(validDb, validCollection, docs, {
            populate: options.populate,
            authorizePopulateTarget: options.authorizePopulateTarget,
            bypassCache: options.bypassCache,
            signal: options.signal,
          })
        : docs;

    return {
      database: validDb,
      collection: validCollection,
      indexed: true,
      indexName: matchedIdx.name,
      indexType: 'secondary',
      items,
      totalCount: bucketPage.totalCount,
      ...(bucketPage.nextCursor !== undefined ? { nextCursor: bucketPage.nextCursor } : {}),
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
    this.assertSchemaPresentIfStrict(validDb, validCollection);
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

    return this.executeValidatedMutation(
      validDb,
      validCollection,
      id,
      mode,
      path,
      schema,
      options.expectedRevision,
      options.signal,
      (current) =>
        this.computeMutationState(
          validDb,
          validCollection,
          id,
          mode,
          schema,
          rawPayload,
          current,
          bounds
        )
    );
  }

  private async executeValidatedMutation(
    validDb: string,
    validCollection: string,
    id: string,
    mode: 'patch' | 'put',
    path: string,
    schema: Schema | undefined,
    expectedRevision: string | undefined,
    signal: AbortSignal | undefined,
    computeState: (
      current: StoredDocument
    ) => ReturnType<GitDBEngine['buildMutationStateFromNextUserFields']>
  ): Promise<DocumentResult> {
    const targetPrefix =
      validDb === DEFAULT_DATABASE_NAME ? validCollection : `${validDb}/${validCollection}`;
    const hasRelations = Boolean(schema && schema.getRelations().length > 0);

    if (!hasRelations) {
      return this.locks.withLock(
        docLockKey(validDb, validCollection, id),
        async () => {
          const current = await this.readCurrentForMutation(
            validCollection,
            id,
            path,
            expectedRevision,
            signal
          );
          const state = computeState(current);
          const indexLocks = [
            ...state.secToAdd.map((t) => t.lockKey),
            ...state.secToRemove.map((t) => t.lockKey),
            ...state.toPut.map((t) => t.lockKey),
            ...state.toDelete.map((t) => t.lockKey),
          ];
          if (indexLocks.length > 0) {
            return this.locks.withLocks(indexLocks, () =>
              this.commitMutationState(
                validDb,
                validCollection,
                id,
                mode,
                path,
                targetPrefix,
                current,
                state,
                signal
              )
            );
          }
          return this.commitMutationState(
            validDb,
            validCollection,
            id,
            mode,
            path,
            targetPrefix,
            current,
            state,
            signal
          );
        },
        {
          timeoutMs: this.settings.timeouts.lockWaitTimeoutMs,
          signal,
        }
      );
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshot = await this.readCurrentForMutation(
        validCollection,
        id,
        path,
        expectedRevision,
        signal
      );
      const state = computeState(snapshot);

      // Single sorted multi-lock acquisition prevents AB-BA deadlocks vs parent cascade/setNull deletes
      const allLocks = [
        docLockKey(validDb, validCollection, id),
        ...state.refDiff.addedRefs.map((r) =>
          docLockKey(r.targetDatabase, r.targetCollection, r.parentId)
        ),
        ...state.refDiff.lockKeys,
        ...state.secToAdd.map((t) => t.lockKey),
        ...state.secToRemove.map((t) => t.lockKey),
        ...state.toPut.map((t) => t.lockKey),
        ...state.toDelete.map((t) => t.lockKey),
      ];

      const attemptOutcome = await this.locks.withLocks(
        allLocks,
        async (): Promise<{ retry: true } | { retry: false; result: DocumentResult }> => {
          const current = await this.readCurrentForMutation(
            validCollection,
            id,
            path,
            expectedRevision,
            signal
          );
          if (current.revision !== snapshot.revision) {
            return { retry: true };
          }

          await this.assertParentReferencesExist(
            validDb,
            validCollection,
            state.refDiff.addedRefs,
            {
              selfId: id,
              selfExists: true,
              signal,
            }
          );

          const result = await this.commitMutationState(
            validDb,
            validCollection,
            id,
            mode,
            path,
            targetPrefix,
            current,
            state,
            signal
          );
          return { retry: false, result };
        },
        {
          timeoutMs: this.settings.timeouts.lockWaitTimeoutMs,
          signal,
        }
      );

      if (!attemptOutcome.retry) {
        return attemptOutcome.result;
      }
    }

    throw new ConflictError(
      `Concurrent modification prevented update of "${validCollection}/${id}" after retries; please retry.`
    );
  }

  private async readCurrentForMutation(
    collection: string,
    id: string,
    path: string,
    expectedRevision: string | undefined,
    signal: AbortSignal | undefined
  ): Promise<StoredDocument> {
    const current = await this.provider.getDocument(path, signal);
    if (!current) {
      this.cache?.invalidate(path);
      throw new NotFoundError(`Document "${id}" was not found in "${collection}".`);
    }
    if (expectedRevision && expectedRevision !== current.revision) {
      throw new PreconditionFailedError('Document revision does not match If-Match.', {
        expectedRevision,
        currentRevision: current.revision,
      });
    }
    return current;
  }

  private computeMutationState(
    validDb: string,
    validCollection: string,
    id: string,
    mode: 'patch' | 'put',
    schema: Schema | undefined,
    rawPayload: unknown,
    current: StoredDocument,
    bounds: { maxDepth: number; maxBytes: number }
  ): {
    nextDoc: Record<string, unknown>;
    toPut: DerivedUniqueTarget[];
    toDelete: DerivedUniqueTarget[];
    secToAdd: DerivedSecondaryTarget[];
    secToRemove: DerivedSecondaryTarget[];
    refDiff: {
      addedRefs: ExtractedDocumentRef[];
      deltas: ReverseReferenceDelta[];
      lockKeys: string[];
    };
  } {
    const existingValue = current.value;
    let nextUserFields: Record<string, unknown>;
    if (mode === 'patch') {
      const checkedPatch = this.requireValid(
        validatePatch(schema, rawPayload, {
          existingId: id,
          existingDocument: existingValue,
          ...bounds,
        })
      );
      const mergedCandidate = { ...existingValue, ...checkedPatch };
      delete mergedCandidate['_id'];
      delete mergedCandidate['createdAt'];
      delete mergedCandidate['updatedAt'];
      nextUserFields = this.requireValid(
        validateReplace(schema, mergedCandidate, {
          existingId: id,
          existingDocument: existingValue,
          ...bounds,
        })
      );
    } else {
      nextUserFields = this.requireValid(
        validateReplace(schema, rawPayload, {
          existingId: id,
          existingDocument: existingValue,
          ...bounds,
        })
      );
    }

    return this.buildMutationStateFromNextUserFields(
      validDb,
      validCollection,
      id,
      schema,
      current,
      nextUserFields
    );
  }

  private buildMutationStateFromNextUserFields(
    validDb: string,
    validCollection: string,
    id: string,
    schema: Schema | undefined,
    current: StoredDocument,
    nextUserFields: Record<string, unknown>
  ): {
    nextDoc: Record<string, unknown>;
    toPut: DerivedUniqueTarget[];
    toDelete: DerivedUniqueTarget[];
    secToAdd: DerivedSecondaryTarget[];
    secToRemove: DerivedSecondaryTarget[];
    refDiff: {
      addedRefs: ExtractedDocumentRef[];
      deltas: ReverseReferenceDelta[];
      lockKeys: string[];
    };
  } {
    const existingValue = current.value;
    const createdAt =
      typeof existingValue['createdAt'] === 'string'
        ? existingValue['createdAt']
        : new Date().toISOString();
    const nowIso = new Date().toISOString();
    const nextDoc: Record<string, unknown> = {
      _id: id,
      ...nextUserFields,
      createdAt,
      updatedAt: nowIso,
    };

    const oldUpdatedAt =
      typeof existingValue['updatedAt'] === 'string' ? existingValue['updatedAt'] : nowIso;
    const oldTargets = deriveUniqueTargetsForDocument(
      validDb,
      validCollection,
      schema,
      existingValue,
      id,
      oldUpdatedAt
    );
    const newTargets = deriveUniqueTargetsForDocument(
      validDb,
      validCollection,
      schema,
      nextDoc,
      id,
      nowIso
    );
    const oldByPath = new Map(oldTargets.map((t) => [t.markerPath, t]));
    const newByPath = new Map(newTargets.map((t) => [t.markerPath, t]));
    const toDelete = oldTargets.filter((t) => !newByPath.has(t.markerPath));
    const toPut = newTargets.filter((t) => !oldByPath.has(t.markerPath));

    const oldSecTargets = deriveSecondaryTargetsForDocument(
      validDb,
      validCollection,
      schema,
      existingValue,
      id,
      oldUpdatedAt
    );
    const newSecTargets = deriveSecondaryTargetsForDocument(
      validDb,
      validCollection,
      schema,
      nextDoc,
      id,
      nowIso
    );
    const oldSecByKey = new Map(oldSecTargets.map((t) => [`${t.index.name}:${t.keyHash}`, t]));
    const newSecByKey = new Map(newSecTargets.map((t) => [`${t.index.name}:${t.keyHash}`, t]));
    const secToRemove = oldSecTargets.filter(
      (t) => !newSecByKey.has(`${t.index.name}:${t.keyHash}`)
    );
    const secToAdd = newSecTargets.filter((t) => !oldSecByKey.has(`${t.index.name}:${t.keyHash}`));

    const oldRefs = extractDocumentRefs(validDb, validCollection, schema, existingValue);
    const newRefs = extractDocumentRefs(validDb, validCollection, schema, nextDoc);
    const refDiff = this.diffDocumentReferences(id, oldRefs, newRefs);

    return { nextDoc, toPut, toDelete, secToAdd, secToRemove, refDiff };
  }

  private async commitMutationState(
    validDb: string,
    validCollection: string,
    id: string,
    mode: 'patch' | 'put',
    path: string,
    targetPrefix: string,
    current: StoredDocument,
    state: ReturnType<GitDBEngine['computeMutationState']>,
    signal: AbortSignal | undefined
  ): Promise<DocumentResult> {
    const { nextDoc, toPut, toDelete, secToAdd, secToRemove, refDiff } = state;

    if (
      toPut.length > 0 ||
      toDelete.length > 0 ||
      secToAdd.length > 0 ||
      secToRemove.length > 0 ||
      refDiff.deltas.length > 0
    ) {
      const secOps =
        secToAdd.length > 0 || secToRemove.length > 0
          ? await stageSecondaryIndexMutations(this.provider, {
              additions: secToAdd,
              removals: secToRemove,
              pageSize: this.secondaryBucketPageSize,
              signal,
            })
          : [];
      const revOps =
        refDiff.deltas.length > 0
          ? await stageReverseReferenceMutations(this.provider, refDiff.deltas, {
              pageSize: this.reverseRefPageSize,
              signal,
            })
          : [];

      const mutations: BatchDocumentMutation[] = [
        {
          docId: id,
          document: nextDoc,
          cacheDocument: true,
          operation: {
            kind: 'put',
            path,
            content: nextDoc,
            precondition: { kind: 'revision', revision: current.revision },
          },
        },
        ...toPut.map((target): BatchDocumentMutation => ({
          docId: target.keyHash,
          document: { ...target.markerPayload },
          cacheDocument: true,
          operation: {
            kind: 'put',
            path: target.markerPath,
            content: { ...target.markerPayload },
            precondition: { kind: 'absent' },
          },
        })),
        ...toDelete.map((target): BatchDocumentMutation => ({
          cacheDocument: false,
          operation: {
            kind: 'delete',
            path: target.markerPath,
            allowMissing: true,
          },
        })),
        ...secOps.map((op): BatchDocumentMutation => ({
          cacheDocument: false,
          operation: op,
        })),
        ...revOps.map((op): BatchDocumentMutation => ({
          cacheDocument: false,
          operation: op,
        })),
      ];

      let batchResult: BatchCommitResult;
      try {
        batchResult = await this.executeBatchDocuments(mutations, {
          commitMessage: `gitdb: ${mode} ${targetPrefix}/${id}`,
          signal,
        });
      } catch (err) {
        return this.mapUniqueConflictError(err, validDb, validCollection, path, toPut, signal);
      }

      return {
        document: nextDoc,
        revision: batchResult.revisions[path] ?? '',
        path,
        commitSha: batchResult.commitSha,
      };
    }

    const committed = await this.coordinator.runExclusive(
      () =>
        this.provider.putDocument(
          path,
          nextDoc,
          { kind: 'revision', revision: current.revision },
          { commitMessage: `gitdb: ${mode} ${targetPrefix}/${id}`, signal }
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
      value: nextDoc,
    });

    return {
      document: nextDoc,
      revision: committed.revision,
      path,
      commitSha: committed.commitSha,
    };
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
    this.assertSchemaPresentIfStrict(validDb, validCollection);

    if (this.settings.limits.requireIfMatch && !options.expectedRevision) {
      throw new PreconditionFailedError(
        'Revision precondition (If-Match) is required for document deletion.'
      );
    }

    return this.runAtomicBatchDelete(validDb, validCollection, [id], `${id}`, options);
  }

  private async runAtomicBatchDelete(
    validDb: string,
    validCollection: string,
    ids: readonly string[],
    targetLabel: string,
    options: { expectedRevision?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<DeleteResult> {
    const targetPrefix =
      validDb === DEFAULT_DATABASE_NAME ? validCollection : `${validDb}/${validCollection}`;
    const ctx = this.getDeletePlannerContext();

    for (let attempt = 0; attempt < 3; attempt++) {
      const plan = await discoverBatchDeletePlan(ctx, {
        database: validDb,
        collection: validCollection,
        ids,
        expectedRevision: options.expectedRevision,
        signal: options.signal,
      });

      const attemptOutcome = await this.locks.withLocks(
        plan.lockKeys,
        async (): Promise<{ stale: true } | { stale: false; result: DeleteResult }> => {
          const built = await buildDeleteBatchMutations(ctx, plan, {
            expectedRevision: options.expectedRevision,
            signal: options.signal,
          });
          if (built.stale) {
            return { stale: true };
          }

          if (
            ids.length === 1 &&
            built.mutations.length === 1 &&
            built.mutations[0]?.operation.kind === 'delete'
          ) {
            const singlePath = built.mutations[0].operation.path;
            const deleted = await this.coordinator.runExclusive(
              () =>
                this.provider.deleteDocument(singlePath, plan.rootNode.revision, {
                  commitMessage: `gitdb: delete ${targetPrefix}/${targetLabel}`,
                  signal: options.signal,
                }),
              options.signal
            );
            this.cache?.invalidate(singlePath);
            this.hooks.onCommitObserved?.({
              commitSha: deleted.commitSha,
              treeSha: deleted.treeSha,
            });
            return { stale: false, result: deleted };
          }

          const batchResult = await this.executeBatchDocuments(built.mutations, {
            commitMessage: `gitdb: delete ${targetPrefix}/${targetLabel}`,
            signal: options.signal,
          });
          return {
            stale: false,
            result: {
              commitSha: batchResult.commitSha,
              treeSha: batchResult.treeSha,
            },
          };
        },
        {
          timeoutMs: this.settings.timeouts.lockWaitTimeoutMs,
          signal: options.signal,
        }
      );

      if (!attemptOutcome.stale) {
        return attemptOutcome.result;
      }
    }

    throw new ConflictError(
      `Concurrent modification prevented deletion of "${validCollection}/${targetLabel}" after retries; please retry.`
    );
  }

  private getDeletePlannerContext(): DeletePlannerContext {
    return {
      provider: this.provider,
      getSchema: (collection, database) => this.schemas.get(collection, database),
      derivePath: (database, collection, id) => this.derivePath(database, collection, id),
      limits: {
        maxCascadeDocs: this.settings.limits.maxCascadeDocs ?? 50,
        maxCascadeDepth: this.settings.limits.maxCascadeDepth ?? 3,
        maxDocumentBytes: this.settings.limits.maxDocumentBytes,
        maxNestingDepth: this.settings.limits.maxNestingDepth,
      },
      secondaryBucketPageSize: this.secondaryBucketPageSize,
      reverseRefPageSize: this.reverseRefPageSize,
    };
  }

  private diffDocumentReferences(
    childId: string,
    oldRefs: readonly ExtractedDocumentRef[],
    newRefs: readonly ExtractedDocumentRef[]
  ): {
    addedRefs: ExtractedDocumentRef[];
    deltas: ReverseReferenceDelta[];
    lockKeys: string[];
  } {
    const keyOf = (r: ExtractedDocumentRef): string =>
      `${r.sourceKey}:${r.targetDatabase}:${r.targetCollection}:${r.parentId}`;
    const oldMap = new Map(oldRefs.map((r) => [keyOf(r), r]));
    const newMap = new Map(newRefs.map((r) => [keyOf(r), r]));

    const addedRefs: ExtractedDocumentRef[] = [];
    const deltas: ReverseReferenceDelta[] = [];
    const lockKeys: string[] = [];

    for (const [k, oldRef] of oldMap) {
      if (!newMap.has(k)) {
        lockKeys.push(oldRef.lockKey);
        deltas.push({
          targetDatabase: oldRef.targetDatabase,
          targetCollection: oldRef.targetCollection,
          parentId: oldRef.parentId,
          sourceKey: oldRef.sourceKey,
          removeChildId: childId,
        });
      }
    }

    for (const [k, newRef] of newMap) {
      if (!oldMap.has(k)) {
        addedRefs.push(newRef);
        lockKeys.push(newRef.lockKey);
        deltas.push({
          targetDatabase: newRef.targetDatabase,
          targetCollection: newRef.targetCollection,
          parentId: newRef.parentId,
          sourceKey: newRef.sourceKey,
          addChildId: childId,
        });
      }
    }

    return { addedRefs, deltas, lockKeys };
  }

  /**
   * Verifies every referenced parent document exists in the target database/collection.
   */
  private async assertParentReferencesExist(
    sourceDatabase: string,
    sourceCollection: string,
    refs: readonly ExtractedDocumentRef[],
    options: {
      selfId?: string | undefined;
      selfExists?: boolean | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<void> {
    if (refs.length === 0) return;

    const checked = new Map<string, boolean>();
    const missingByRel = new Map<
      string,
      { fieldPath: string; targetDatabase: string; targetCollection: string; ids: string[] }
    >();

    for (const ref of refs) {
      const targetKey = `${ref.targetDatabase}:${ref.targetCollection}:${ref.parentId}`;
      let exists = checked.get(targetKey);
      if (exists === undefined) {
        if (
          options.selfExists &&
          options.selfId === ref.parentId &&
          ref.targetDatabase === sourceDatabase &&
          ref.targetCollection === sourceCollection
        ) {
          exists = true;
        } else {
          const parentPath = this.derivePath(
            ref.targetDatabase,
            ref.targetCollection,
            ref.parentId
          );
          const stored = await this.provider.getDocument(parentPath, options.signal);
          exists = stored !== null;
        }
        checked.set(targetKey, exists);
      }

      if (!exists) {
        const relKey = `${ref.relation.fieldPath}:${ref.targetDatabase}:${ref.targetCollection}`;
        let group = missingByRel.get(relKey);
        if (!group) {
          group = {
            fieldPath: ref.relation.fieldPath,
            targetDatabase: ref.targetDatabase,
            targetCollection: ref.targetCollection,
            ids: [],
          };
          missingByRel.set(relKey, group);
        }
        if (!group.ids.includes(ref.parentId)) {
          group.ids.push(ref.parentId);
        }
      }
    }

    const firstMissing = missingByRel.values().next().value;
    if (firstMissing) {
      throw new InvalidReferenceError(
        `Referenced document(s) [${firstMissing.ids.join(', ')}] in "${firstMissing.targetCollection}" do not exist for field "${firstMissing.fieldPath}".`,
        {
          database: sourceDatabase,
          collection: sourceCollection,
          fieldPath: firstMissing.fieldPath,
          targetDatabase: firstMissing.targetDatabase,
          targetCollection: firstMissing.targetCollection,
          missingIds: firstMissing.ids,
        }
      );
    }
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
   * Resolves paginated referencing child documents for a parent `_id` directly from the
   * deterministic reverse-reference index (`O(1)` read, zero full-collection scan).
   */
  public async listReferencingDocuments(
    collection: string,
    parentId: string,
    childCollection: string,
    options: {
      database?: string | undefined;
      childDatabase?: string | undefined;
      field?: string | undefined;
      cursor?: string | undefined;
      limit?: number | undefined;
      includeValues?: boolean | undefined;
      bypassCache?: boolean | undefined;
      populate?: PopulateInput | undefined;
      authorizePopulateTarget?:
        ((target: { database: string; collection: string }) => Promise<void> | void) | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<{
    database: string;
    collection: string;
    parentId: string;
    childDatabase: string;
    childCollection: string;
    field?: string | undefined;
    items: Array<
      ListDocumentsItem & {
        document?: Record<string, unknown> | undefined;
        commitSha?: string | undefined;
      }
    >;
    totalCount: number;
    nextCursor?: string | undefined;
    limit: number;
  }> {
    const validParentDb = this.validateDatabase(options.database);
    const validParentCol = this.validateCollection(collection);
    const rawParentId = typeof parentId === 'string' ? parentId : '';
    if (!isValidObjectId(parentId)) {
      throw new ValidationError(`Invalid parent ObjectId "${rawParentId}".`);
    }
    const validChildDb = this.validateDatabase(options.childDatabase ?? validParentDb);
    const validChildCol = this.validateCollection(childCollection);
    this.assertSchemaPresentIfStrict(validParentDb, validParentCol);
    this.assertSchemaPresentIfStrict(validChildDb, validChildCol);

    let fieldFilter: string | undefined;
    if (options.field !== undefined) {
      const trimmed = options.field.trim();
      if (!trimmed) {
        throw new ValidationError('Reverse lookup "field" filter cannot be empty.');
      }
      fieldFilter = trimmed;
    }

    let offset = 0;
    if (options.cursor) {
      try {
        const decoded = JSON.parse(
          Buffer.from(options.cursor, 'base64url').toString('utf8')
        ) as Record<string, unknown>;
        const rawOffset = decoded['offset'];
        if (typeof rawOffset !== 'number' || !Number.isInteger(rawOffset) || rawOffset < 0) {
          throw new Error('invalid offset');
        }
        offset = rawOffset;
      } catch {
        throw new ValidationError('Invalid reverse lookup cursor.');
      }
    }

    if (options.populate !== undefined && options.includeValues) {
      await this.populateRecords(validChildDb, validChildCol, [], {
        populate: options.populate,
        authorizePopulateTarget: options.authorizePopulateTarget,
        bypassCache: options.bypassCache,
        signal: options.signal,
      });
    }

    const maxLimit = this.settings.limits.maxListLimit;
    const defaultLimit = this.settings.limits.defaultListLimit;
    const limit = Math.max(1, Math.min(options.limit ?? defaultLimit, maxLimit));

    const loaded = await loadReverseReferencesForParent(this.provider, {
      database: validParentDb,
      collection: validParentCol,
      parentId,
      signal: options.signal,
    });

    const childIdSet = new Set<string>();
    if (fieldFilter !== undefined) {
      const srcKey = makeSourceKey(validChildDb, validChildCol, fieldFilter);
      for (const cid of loaded.bySourceKey.get(srcKey) ?? []) {
        childIdSet.add(cid);
      }
    } else {
      for (const [srcKey, ids] of loaded.bySourceKey.entries()) {
        const parsed = parseSourceKey(srcKey);
        if (parsed && parsed.sourceDb === validChildDb && parsed.sourceCol === validChildCol) {
          for (const cid of ids) {
            childIdSet.add(cid);
          }
        }
      }
    }

    const allChildIds = [...childIdSet].sort();
    const totalCount = allChildIds.length;
    const sliceIds = allChildIds.slice(offset, offset + limit);
    const nextOffset = offset + sliceIds.length;
    const nextCursor =
      nextOffset < totalCount
        ? Buffer.from(JSON.stringify({ offset: nextOffset }), 'utf8').toString('base64url')
        : undefined;

    if (!options.includeValues) {
      const items = sliceIds.map((cid) => {
        const p = this.derivePath(validChildDb, validChildCol, cid);
        const rev = this.cache?.peekRevision(p);
        return {
          _id: cid,
          path: p,
          ...(rev !== undefined ? { revision: rev } : {}),
        };
      });
      return {
        database: validParentDb,
        collection: validParentCol,
        parentId,
        childDatabase: validChildDb,
        childCollection: validChildCol,
        ...(fieldFilter !== undefined ? { field: fieldFilter } : {}),
        items,
        totalCount,
        ...(nextCursor !== undefined ? { nextCursor } : {}),
        limit,
      };
    }

    const fetchedDocs: DocumentResult[] = [];
    for (let i = 0; i < sliceIds.length; i += 6) {
      const chunk = sliceIds.slice(i, i + 6);
      const loadedChunk = await Promise.all(
        chunk.map((cid) =>
          this.getDocument(validChildCol, cid, {
            database: validChildDb,
            bypassCache: options.bypassCache,
            signal: options.signal,
          })
        )
      );
      for (const doc of loadedChunk) {
        if (doc) fetchedDocs.push(doc);
      }
    }

    const finalDocs =
      options.populate !== undefined
        ? await this.populateRecords(validChildDb, validChildCol, fetchedDocs, {
            populate: options.populate,
            authorizePopulateTarget: options.authorizePopulateTarget,
            bypassCache: options.bypassCache,
            signal: options.signal,
          })
        : fetchedDocs;

    const items = finalDocs.map((doc) => ({
      _id: typeof doc.document['_id'] === 'string' ? doc.document['_id'] : '',
      path: doc.path,
      revision: doc.revision,
      document: doc.document,
      ...(doc.commitSha !== undefined ? { commitSha: doc.commitSha } : {}),
    }));

    return {
      database: validParentDb,
      collection: validParentCol,
      parentId,
      childDatabase: validChildDb,
      childCollection: validChildCol,
      ...(fieldFilter !== undefined ? { field: fieldFilter } : {}),
      items,
      totalCount,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
      limit,
    };
  }

  private buildQueryPlannerContext(validDb: string): QueryPlannerContext {
    return {
      provider: this.provider,
      getSchema: (collection, database) => this.schemas.get(collection, database),
      layout: this.getLayout(),
      collectionsRoot: this.getCollectionsRoot(),
      legacyRoot: this.isLegacyRootDatabase(validDb),
      limits: {
        defaultListLimit: this.settings.limits.defaultListLimit,
        maxListLimit: this.settings.limits.maxListLimit,
        maxScanDocs: this.settings.limits.maxScanDocs ?? 500,
        maxApiCallsPerQuery: this.settings.limits.maxApiCallsPerQuery ?? 100,
      },
      readDocumentById: (database, collection, id, readOpts) =>
        this.getDocument(collection, id, {
          database,
          bypassCache: readOpts.bypassCache,
          onUpstreamRead: readOpts.onUpstreamRead,
          signal: readOpts.signal,
        }),
      findByUniqueKey: (collection, keyFields, uniqOpts) =>
        this.findByUniqueKey(collection, keyFields, {
          database: uniqOpts.database,
          bypassCache: uniqOpts.bypassCache,
          onUpstreamRead: uniqOpts.onUpstreamRead,
          signal: uniqOpts.signal,
        }),
    };
  }

  /**
   * Executes a bounded Mongo-style query with index selection (`_id`, unique, secondary, reverse ref),
   * safe predicate evaluation, projection (`select`), sorting, `skip`/`limit`/cursor pagination, and single-hop populate.
   */
  public async findDocuments(
    collection: string,
    options: {
      database?: string | undefined;
      filter?: unknown;
      projection?: FieldProjectionInput | undefined;
      sort?: unknown;
      limit?: number | undefined;
      skip?: number | undefined;
      cursor?: string | undefined;
      bypassCache?: boolean | undefined;
      bypassListLimitCap?: boolean | undefined;
      populate?: PopulateInput | undefined;
      authorizePopulateTarget?:
        ((target: { database: string; collection: string }) => Promise<void> | void) | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<FindQueryResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);

    if (options.populate !== undefined) {
      await this.populateRecords(validDb, validCollection, [], {
        populate: options.populate,
        authorizePopulateTarget: options.authorizePopulateTarget,
        bypassCache: options.bypassCache,
        signal: options.signal,
      });
    }

    const result = (await executeQueryPlan(this.buildQueryPlannerContext(validDb), {
      database: validDb,
      collection: validCollection,
      filter: options.filter,
      projection: options.projection,
      sort: options.sort,
      limit: options.limit,
      skip: options.skip,
      cursor: options.cursor,
      bypassCache: options.bypassCache,
      bypassListLimitCap: options.bypassListLimitCap,
      signal: options.signal,
      mode: 'find',
    })) as FindQueryResult;

    if (options.populate !== undefined && result.items.length > 0) {
      result.items = await this.populateRecords(validDb, validCollection, result.items, {
        populate: options.populate,
        authorizePopulateTarget: options.authorizePopulateTarget,
        bypassCache: options.bypassCache,
        signal: options.signal,
      });
    }

    return result;
  }

  /**
   * Counts documents matching a Mongo-style filter using index acceleration or bounded scans.
   */
  public async countDocuments(
    collection: string,
    options: {
      database?: string | undefined;
      filter?: unknown;
      bypassCache?: boolean | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<CountQueryResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);

    return (await executeQueryPlan(this.buildQueryPlannerContext(validDb), {
      database: validDb,
      collection: validCollection,
      filter: options.filter,
      bypassCache: options.bypassCache,
      signal: options.signal,
      mode: 'count',
    })) as CountQueryResult;
  }

  /**
   * Atomically inserts up to `maxBulkMutationDocs` documents in a single multi-file Git commit
   * with full Schema validation, intra-batch and remote unique enforcement, and referential integrity.
   */
  public async insertManyDocuments(
    collection: string,
    rawDocuments: readonly unknown[],
    options: { database?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<{ insertedCount: number; items: DocumentResult[]; commitSha: string }> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);

    const maxBulk = this.settings.limits.maxBulkMutationDocs ?? 50;
    if (!Array.isArray(rawDocuments) || rawDocuments.length === 0) {
      throw new ValidationError('insertMany requires a non-empty array of documents.');
    }
    if (rawDocuments.length > maxBulk) {
      throw new ValidationError(
        `insertMany batch size (${rawDocuments.length}) exceeds maxBulkMutationDocs (${maxBulk}).`
      );
    }

    const schema = this.schemas.get(validCollection, validDb);
    const bounds = this.getPayloadBounds();
    const targetPrefix =
      validDb === DEFAULT_DATABASE_NAME ? validCollection : `${validDb}/${validCollection}`;
    const nowIso = new Date().toISOString();

    const prepared: Array<{
      id: string;
      path: string;
      document: Record<string, unknown>;
      uniqueTargets: DerivedUniqueTarget[];
      secTargets: DerivedSecondaryTarget[];
      refTargets: ExtractedDocumentRef[];
    }> = [];
    const batchDocIds = new Set<string>();
    const seenMarkerPaths = new Set<string>();
    const lockSet = new Set<string>();

    for (const item of rawDocuments) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new ValidationError('Each item in insertMany must be a plain JSON document.');
      }
      const rawObj = item as Record<string, unknown>;
      if (
        rawObj['_id'] !== undefined &&
        (typeof rawObj['_id'] !== 'string' || !isValidObjectId(rawObj['_id']))
      ) {
        throw new ValidationError('Document "_id" in insertMany must be a valid 24-hex ObjectId.');
      }
      const explicitId = typeof rawObj['_id'] === 'string' ? rawObj['_id'] : generateObjectId();
      if (batchDocIds.has(explicitId)) {
        throw new ConflictError(`Duplicate _id "${explicitId}" inside insertMany batch.`);
      }
      batchDocIds.add(explicitId);

      const userFields = this.requireValid(validateCreate(schema, rawObj, bounds));
      const document: Record<string, unknown> = {
        _id: explicitId,
        ...userFields,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const path = this.derivePath(validDb, validCollection, explicitId);
      const uniqueTargets = deriveUniqueTargetsForDocument(
        validDb,
        validCollection,
        schema,
        document,
        explicitId,
        nowIso
      );
      for (const u of uniqueTargets) {
        if (seenMarkerPaths.has(u.markerPath)) {
          const fields = Object.keys(u.index.fields);
          throw new UniqueConstraintError(
            `Unique constraint violation on "${validCollection}" (${fields.join(', ')}) for index "${u.index.name}" within insertMany batch.`,
            { database: validDb, collection: validCollection, indexName: u.index.name, fields }
          );
        }
        seenMarkerPaths.add(u.markerPath);
        lockSet.add(u.lockKey);
      }

      const secTargets = deriveSecondaryTargetsForDocument(
        validDb,
        validCollection,
        schema,
        document,
        explicitId,
        nowIso
      );
      for (const s of secTargets) lockSet.add(s.lockKey);

      const refTargets = extractDocumentRefs(validDb, validCollection, schema, document);
      for (const r of refTargets) {
        lockSet.add(docLockKey(r.targetDatabase, r.targetCollection, r.parentId));
        lockSet.add(r.lockKey);
      }

      lockSet.add(docLockKey(validDb, validCollection, explicitId));
      prepared.push({ id: explicitId, path, document, uniqueTargets, secTargets, refTargets });
    }

    const allUniqueTargets = prepared.flatMap((p) => p.uniqueTargets);
    const allSecTargets = prepared.flatMap((p) => p.secTargets);
    const allRefTargets = prepared.flatMap((p) => p.refTargets);
    const externalRefs = allRefTargets.filter(
      (r) =>
        !(
          r.targetDatabase === validDb &&
          r.targetCollection === validCollection &&
          batchDocIds.has(r.parentId)
        )
    );

    return this.locks.withLocks(
      [...lockSet],
      async () => {
        await this.assertParentReferencesExist(validDb, validCollection, externalRefs, {
          signal: options.signal,
        });

        const secOps =
          allSecTargets.length > 0
            ? await stageSecondaryIndexMutations(this.provider, {
                additions: allSecTargets,
                removals: [],
                pageSize: this.secondaryBucketPageSize,
                signal: options.signal,
              })
            : [];

        const revDeltas: ReverseReferenceDelta[] = [];
        for (const p of prepared) {
          for (const r of p.refTargets) {
            revDeltas.push({
              targetDatabase: r.targetDatabase,
              targetCollection: r.targetCollection,
              parentId: r.parentId,
              sourceKey: r.sourceKey,
              addChildId: p.id,
            });
          }
        }
        const revOps =
          revDeltas.length > 0
            ? await stageReverseReferenceMutations(this.provider, revDeltas, {
                pageSize: this.reverseRefPageSize,
                signal: options.signal,
              })
            : [];

        const mutations: BatchDocumentMutation[] = [
          ...prepared.map((p): BatchDocumentMutation => ({
            docId: p.id,
            document: p.document,
            cacheDocument: true,
            operation: {
              kind: 'put',
              path: p.path,
              content: p.document,
              precondition: { kind: 'absent' },
            },
          })),
          ...allUniqueTargets.map((target): BatchDocumentMutation => ({
            docId: target.keyHash,
            document: { ...target.markerPayload },
            cacheDocument: true,
            operation: {
              kind: 'put',
              path: target.markerPath,
              content: { ...target.markerPayload },
              precondition: { kind: 'absent' },
            },
          })),
          ...secOps.map((op): BatchDocumentMutation => ({ cacheDocument: false, operation: op })),
          ...revOps.map((op): BatchDocumentMutation => ({ cacheDocument: false, operation: op })),
        ];

        if (mutations.length > 500) {
          throw new ValidationError(
            `insertMany batch requires ${mutations.length} file operations, exceeding max atomic commit limit (500).`
          );
        }

        let batchResult: BatchCommitResult;
        try {
          batchResult = await this.executeBatchDocuments(mutations, {
            commitMessage: `gitdb: insertMany ${prepared.length} docs into ${targetPrefix}`,
            signal: options.signal,
          });
        } catch (err) {
          return this.mapUniqueConflictError(
            err,
            validDb,
            validCollection,
            '',
            allUniqueTargets,
            options.signal
          );
        }

        return {
          insertedCount: prepared.length,
          commitSha: batchResult.commitSha,
          items: prepared.map((p) => ({
            document: p.document,
            revision: batchResult.revisions[p.path] ?? '',
            path: p.path,
            commitSha: batchResult.commitSha,
          })),
        };
      },
      {
        timeoutMs: this.settings.timeouts.lockWaitTimeoutMs,
        signal: options.signal,
      }
    );
  }

  private computeMongoUpdateState(
    validDb: string,
    validCollection: string,
    id: string,
    schema: Schema | undefined,
    parsedUpdate: ParsedMongoUpdate,
    current: StoredDocument,
    bounds: { maxDepth: number; maxBytes: number }
  ): ReturnType<GitDBEngine['buildMutationStateFromNextUserFields']> {
    const candidate = applyMongoUpdate(current.value, parsedUpdate, {
      isInsert: false,
      nowIso: new Date().toISOString(),
    });
    const nextUserFields = this.requireValid(
      validateReplace(schema, candidate, {
        existingId: id,
        existingDocument: current.value,
        ...bounds,
      })
    );
    return this.buildMutationStateFromNextUserFields(
      validDb,
      validCollection,
      id,
      schema,
      current,
      nextUserFields
    );
  }

  /**
   * Finds the first document matching `filter` and applies Mongo update operators atomically
   * (`$set`, `$unset`, `$inc`, `$push`, `$pull`, `$addToSet`, `$min`, `$max`, `$currentDate`),
   * optionally upserting a validated new document or returning `'before'` / `'after'`.
   */
  public async updateOneByFilter(
    collection: string,
    filter: unknown,
    rawUpdate: unknown,
    options: {
      database?: string | undefined;
      upsert?: boolean | undefined;
      returnDocument?: 'before' | 'after' | undefined;
      expectedRevision?: string | undefined;
      populate?: PopulateInput | undefined;
      authorizePopulateTarget?:
        ((target: { database: string; collection: string }) => Promise<void> | void) | undefined;
      bypassCache?: boolean | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<{
    matchedCount: number;
    modifiedCount: number;
    upsertedCount: number;
    upsertedId?: string | undefined;
    document: DocumentResult | null;
    commitSha?: string | undefined;
  }> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);

    const parsedFilter = parseMongoFilter(filter);
    const parsedUpdate = parseMongoUpdate(rawUpdate);
    const schema = this.schemas.get(validCollection, validDb);
    const bounds = this.getPayloadBounds();

    if (options.populate !== undefined) {
      await this.populateRecords(validDb, validCollection, [], {
        populate: options.populate,
        authorizePopulateTarget: options.authorizePopulateTarget,
        bypassCache: options.bypassCache,
        signal: options.signal,
      });
    }

    const found = await this.findDocuments(validCollection, {
      database: validDb,
      filter,
      limit: 1,
      bypassCache: options.bypassCache,
      signal: options.signal,
    });

    const match = found.items[0];
    if (!match) {
      if (!options.upsert) {
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0, document: null };
      }

      const seed = deriveUpsertSeedFields(parsedFilter);
      const candidate = applyMongoUpdate(seed, parsedUpdate, {
        isInsert: true,
        nowIso: new Date().toISOString(),
      });
      const created = await this.createDocument(validCollection, candidate, {
        database: validDb,
        signal: options.signal,
      });
      const outDoc =
        options.populate !== undefined
          ? ((
              await this.populateRecords(validDb, validCollection, [created], {
                populate: options.populate,
                authorizePopulateTarget: options.authorizePopulateTarget,
                bypassCache: options.bypassCache,
                signal: options.signal,
              })
            )[0] ?? created)
          : created;
      return {
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 1,
        upsertedId: typeof created.document['_id'] === 'string' ? created.document['_id'] : '',
        document: outDoc,
        ...(created.commitSha !== undefined ? { commitSha: created.commitSha } : {}),
      };
    }

    const targetId = typeof match.document['_id'] === 'string' ? match.document['_id'] : '';
    const path = this.derivePath(validDb, validCollection, targetId);
    const updated = await this.executeValidatedMutation(
      validDb,
      validCollection,
      targetId,
      'patch',
      path,
      schema,
      options.expectedRevision,
      options.signal,
      (current) =>
        this.computeMongoUpdateState(
          validDb,
          validCollection,
          targetId,
          schema,
          parsedUpdate,
          current,
          bounds
        )
    );

    const baseResult = options.returnDocument === 'before' ? match : updated;
    const populatedResult =
      options.populate !== undefined
        ? ((
            await this.populateRecords(validDb, validCollection, [baseResult], {
              populate: options.populate,
              authorizePopulateTarget: options.authorizePopulateTarget,
              bypassCache: options.bypassCache,
              signal: options.signal,
            })
          )[0] ?? baseResult)
        : baseResult;

    return {
      matchedCount: 1,
      modifiedCount: 1,
      upsertedCount: 0,
      document: populatedResult,
      ...(updated.commitSha !== undefined ? { commitSha: updated.commitSha } : {}),
    };
  }

  /**
   * Atomically updates all documents matching `filter` (bounded by `maxBulkMutationDocs`)
   * in a single multi-file commit with full schema/index/relation rollback on conflict.
   */
  public async updateManyByFilter(
    collection: string,
    filter: unknown,
    rawUpdate: unknown,
    options: { database?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<{ matchedCount: number; modifiedCount: number; commitSha?: string | undefined }> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);

    parseMongoFilter(filter);
    const parsedUpdate = parseMongoUpdate(rawUpdate);
    const schema = this.schemas.get(validCollection, validDb);
    const bounds = this.getPayloadBounds();
    const maxBulk = this.settings.limits.maxBulkMutationDocs ?? 50;
    const targetPrefix =
      validDb === DEFAULT_DATABASE_NAME ? validCollection : `${validDb}/${validCollection}`;

    for (let attempt = 0; attempt < 3; attempt++) {
      const found = await this.findDocuments(validCollection, {
        database: validDb,
        filter,
        limit: maxBulk + 1,
        bypassCache: true,
        bypassListLimitCap: true,
        signal: options.signal,
      });

      if (found.items.length === 0) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      if (found.items.length > maxBulk) {
        throw new ValidationError(
          `updateMany matched more than maxBulkMutationDocs (${maxBulk}) documents on "${validCollection}".`
        );
      }

      const lockSet = new Set<string>();
      const preparedItems: Array<{
        id: string;
        path: string;
        snapshotRevision: string;
        state: ReturnType<GitDBEngine['computeMongoUpdateState']>;
      }> = [];
      const seenPutMarkerPaths = new Set<string>();

      for (const item of found.items) {
        const id = typeof item.document['_id'] === 'string' ? item.document['_id'] : '';
        const p = this.derivePath(validDb, validCollection, id);
        const state = this.computeMongoUpdateState(
          validDb,
          validCollection,
          id,
          schema,
          parsedUpdate,
          { id, path: p, revision: item.revision, value: item.document },
          bounds
        );

        for (const u of state.toPut) {
          if (seenPutMarkerPaths.has(u.markerPath)) {
            const fields = Object.keys(u.index.fields);
            throw new UniqueConstraintError(
              `Unique constraint violation on "${validCollection}" (${fields.join(', ')}) for index "${u.index.name}" within updateMany batch.`,
              { database: validDb, collection: validCollection, indexName: u.index.name, fields }
            );
          }
          seenPutMarkerPaths.add(u.markerPath);
          lockSet.add(u.lockKey);
        }
        for (const u of state.toDelete) lockSet.add(u.lockKey);
        for (const s of state.secToAdd) lockSet.add(s.lockKey);
        for (const s of state.secToRemove) lockSet.add(s.lockKey);
        for (const r of state.refDiff.addedRefs) {
          lockSet.add(docLockKey(r.targetDatabase, r.targetCollection, r.parentId));
        }
        for (const lk of state.refDiff.lockKeys) lockSet.add(lk);
        lockSet.add(docLockKey(validDb, validCollection, id));

        preparedItems.push({ id, path: p, snapshotRevision: item.revision, state });
      }

      const attemptOutcome = await this.locks.withLocks(
        [...lockSet],
        async (): Promise<
          | { retry: true }
          | {
              retry: false;
              result: { matchedCount: number; modifiedCount: number; commitSha: string };
            }
        > => {
          const allAddedRefs: ExtractedDocumentRef[] = [];
          const allSecAdd: DerivedSecondaryTarget[] = [];
          const allSecRemove: DerivedSecondaryTarget[] = [];
          const allRevDeltas: ReverseReferenceDelta[] = [];
          const putUniqueByPath = new Map<string, DerivedUniqueTarget>();
          const delUniquePaths = new Set<string>();
          const docMutations: BatchDocumentMutation[] = [];

          for (const prep of preparedItems) {
            const current = await this.provider.getDocument(prep.path, options.signal);
            if (!current || current.revision !== prep.snapshotRevision) {
              return { retry: true };
            }
            allAddedRefs.push(...prep.state.refDiff.addedRefs);
            allSecAdd.push(...prep.state.secToAdd);
            allSecRemove.push(...prep.state.secToRemove);
            allRevDeltas.push(...prep.state.refDiff.deltas);
            for (const u of prep.state.toPut) putUniqueByPath.set(u.markerPath, u);
            for (const u of prep.state.toDelete) delUniquePaths.add(u.markerPath);

            docMutations.push({
              docId: prep.id,
              document: prep.state.nextDoc,
              cacheDocument: true,
              operation: {
                kind: 'put',
                path: prep.path,
                content: prep.state.nextDoc,
                precondition: { kind: 'revision', revision: current.revision },
              },
            });
          }

          await this.assertParentReferencesExist(validDb, validCollection, allAddedRefs, {
            signal: options.signal,
          });

          const uniqueOps: BatchDocumentMutation[] = [];
          for (const delPath of delUniquePaths) {
            if (!putUniqueByPath.has(delPath)) {
              uniqueOps.push({
                cacheDocument: false,
                operation: { kind: 'delete', path: delPath, allowMissing: true },
              });
            }
          }
          for (const [mPath, target] of putUniqueByPath.entries()) {
            let precondition: WritePrecondition = { kind: 'absent' };
            if (delUniquePaths.has(mPath)) {
              const existingMarker = await this.provider.getDocument(mPath, options.signal);
              if (existingMarker) {
                precondition = { kind: 'revision', revision: existingMarker.revision };
              }
            }
            uniqueOps.push({
              docId: target.keyHash,
              document: { ...target.markerPayload },
              cacheDocument: true,
              operation: {
                kind: 'put',
                path: mPath,
                content: { ...target.markerPayload },
                precondition,
              },
            });
          }

          const secOps =
            allSecAdd.length > 0 || allSecRemove.length > 0
              ? await stageSecondaryIndexMutations(this.provider, {
                  additions: allSecAdd,
                  removals: allSecRemove,
                  pageSize: this.secondaryBucketPageSize,
                  signal: options.signal,
                })
              : [];
          const revOps =
            allRevDeltas.length > 0
              ? await stageReverseReferenceMutations(this.provider, allRevDeltas, {
                  pageSize: this.reverseRefPageSize,
                  signal: options.signal,
                })
              : [];

          const allMutations: BatchDocumentMutation[] = [
            ...docMutations,
            ...uniqueOps,
            ...secOps.map((op): BatchDocumentMutation => ({ cacheDocument: false, operation: op })),
            ...revOps.map((op): BatchDocumentMutation => ({ cacheDocument: false, operation: op })),
          ];

          if (allMutations.length > 500) {
            throw new ValidationError(
              `updateMany requires ${allMutations.length} file operations, exceeding max atomic commit limit (500).`
            );
          }

          let batchResult: BatchCommitResult;
          try {
            batchResult = await this.executeBatchDocuments(allMutations, {
              commitMessage: `gitdb: updateMany ${preparedItems.length} docs in ${targetPrefix}`,
              signal: options.signal,
            });
          } catch (err) {
            return this.mapUniqueConflictError(
              err,
              validDb,
              validCollection,
              '',
              [...putUniqueByPath.values()],
              options.signal
            );
          }

          return {
            retry: false,
            result: {
              matchedCount: preparedItems.length,
              modifiedCount: preparedItems.length,
              commitSha: batchResult.commitSha,
            },
          };
        },
        {
          timeoutMs: this.settings.timeouts.lockWaitTimeoutMs,
          signal: options.signal,
        }
      );

      if (!attemptOutcome.retry) {
        return attemptOutcome.result;
      }
    }

    throw new ConflictError(
      `Concurrent modification prevented updateMany on "${validCollection}" after retries; please retry.`
    );
  }

  /**
   * Deletes the first document matching `filter`, enforcing referential integrity (`restrict`/`setNull`/`cascade`)
   * and optional `If-Match` revision precondition.
   */
  public async deleteOneByFilter(
    collection: string,
    filter: unknown,
    options: {
      database?: string | undefined;
      expectedRevision?: string | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<{
    deletedCount: number;
    deleted?: DocumentResult | undefined;
    commitSha?: string | undefined;
    treeSha?: string | undefined;
  }> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);
    parseMongoFilter(filter);

    const found = await this.findDocuments(validCollection, {
      database: validDb,
      filter,
      limit: 1,
      bypassCache: true,
      signal: options.signal,
    });

    const match = found.items[0];
    if (!match) {
      return { deletedCount: 0 };
    }

    const id = typeof match.document['_id'] === 'string' ? match.document['_id'] : '';
    const deleted = await this.runAtomicBatchDelete(validDb, validCollection, [id], id, {
      expectedRevision: options.expectedRevision,
      signal: options.signal,
    });

    return {
      deletedCount: 1,
      deleted: match,
      commitSha: deleted.commitSha,
      treeSha: deleted.treeSha,
    };
  }

  /**
   * Atomically deletes all matching documents (bounded by `maxBulkMutationDocs`)
   * in a single commit enforcing referential integrity across the entire deletion closure.
   */
  public async deleteManyByFilter(
    collection: string,
    filter: unknown,
    options: { database?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<{
    deletedCount: number;
    deletedIds: string[];
    commitSha?: string | undefined;
    treeSha?: string | undefined;
  }> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    this.assertSchemaPresentIfStrict(validDb, validCollection);
    parseMongoFilter(filter);

    const maxBulk = this.settings.limits.maxBulkMutationDocs ?? 50;
    const found = await this.findDocuments(validCollection, {
      database: validDb,
      filter,
      limit: maxBulk + 1,
      bypassCache: true,
      bypassListLimitCap: true,
      signal: options.signal,
    });

    if (found.items.length === 0) {
      return { deletedCount: 0, deletedIds: [] };
    }
    if (found.items.length > maxBulk) {
      throw new ValidationError(
        `deleteMany matched more than maxBulkMutationDocs (${maxBulk}) documents on "${validCollection}".`
      );
    }

    const ids = found.items.map((item) =>
      typeof item.document['_id'] === 'string' ? item.document['_id'] : ''
    );
    const deleted = await this.runAtomicBatchDelete(
      validDb,
      validCollection,
      ids,
      `batch(${ids.length})`,
      { signal: options.signal }
    );

    return {
      deletedCount: ids.length,
      deletedIds: ids,
      commitSha: deleted.commitSha,
      treeSha: deleted.treeSha,
    };
  }

  /**
   * Scans bounded existing documents in a collection against its currently registered schema
   * to surface validation drift before tightening rules or switching to strict schemaMode.
   */
  public async auditCollectionSchema(
    collection: string,
    options: {
      database?: string | undefined;
      cursor?: string | undefined;
      maxDocuments?: number | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<CollectionSchemaAuditResult> {
    const validDb = this.validateDatabase(options.database);
    const validCollection = this.validateCollection(collection);
    const schema = this.schemas.get(validCollection, validDb);
    const schemaMode = this.getEffectiveSchemaMode(validDb);
    const limit = Math.max(1, Math.min(options.maxDocuments ?? 100, 200));
    const bounds = this.getPayloadBounds();

    const page = await this.listDocuments(validCollection, {
      database: validDb,
      cursor: options.cursor,
      limit,
      signal: options.signal,
    });

    let scanned = 0;
    let validCount = 0;
    let invalidCount = 0;
    const invalidSamples: Array<{ _id: string; issues: readonly ValidationIssue[] }> = [];

    if (!schema) {
      return {
        database: validDb,
        collection: validCollection,
        hasSchema: false,
        schemaMode,
        scanned: page.items.length,
        validCount: schemaMode === 'strict' ? 0 : page.items.length,
        invalidCount: schemaMode === 'strict' ? page.items.length : 0,
        truncated: Boolean(page.nextCursor),
        ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
        invalidSamples:
          schemaMode === 'strict'
            ? page.items.slice(0, 50).map((item) => ({
                _id: item._id,
                issues: [
                  {
                    path: '',
                    code: 'schema_required',
                    message: 'No registered schema exists under strict schemaMode.',
                  },
                ],
              }))
            : [],
      };
    }

    for (const item of page.items) {
      const env = await this.getDocument(validCollection, item._id, {
        database: validDb,
        bypassCache: false,
        signal: options.signal,
      });
      if (!env) continue;
      scanned += 1;
      const candidate = { ...env.document };
      delete candidate['_id'];
      delete candidate['createdAt'];
      delete candidate['updatedAt'];
      const check = validateCreate(schema, candidate, bounds);
      if (check.valid) {
        validCount += 1;
      } else {
        invalidCount += 1;
        if (invalidSamples.length < 50) {
          invalidSamples.push({ _id: item._id, issues: check.issues });
        }
      }
    }

    return {
      database: validDb,
      collection: validCollection,
      hasSchema: true,
      schemaMode,
      scanned,
      validCount,
      invalidCount,
      truncated: Boolean(page.nextCursor),
      ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
      invalidSamples,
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
