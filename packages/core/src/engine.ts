import {
  documentPath,
  generateObjectId,
  parseDocumentPath,
  SchemaValidationError,
  validateCollectionName,
  validateCreate,
  validatePatch,
  validateReplace,
  type DocumentLayout,
  type ValidationResult,
} from '@gitdb/schema';
import type { SchemaRegistry } from './collections/schema-registry.js';
import type { KeyedAsyncLockManager } from './concurrency/doc-locks.js';
import type { RepoCommitCoordinator } from './concurrency/repo-coordinator.js';
import { NotFoundError, PreconditionFailedError, ValidationError } from './errors/domain-error.js';
import type {
  CommitResult,
  ControlPlaneRepoProvider,
  DeleteResult,
  StorageProvider,
  StoredDocument,
  WritePrecondition,
} from './storage/provider.js';
import type { RepoConfigFile, RepoSettingsFile } from './storage/repo-files.js';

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
  set(doc: StoredDocument): void;
  invalidate(path: string): void;
  peekRevision(path: string): string | undefined;
}

export interface EngineHooks {
  onCommitObserved?:
    | ((result: { commitSha?: string | undefined; treeSha?: string | undefined }) => void)
    | undefined;
  dedupeRead?:
    (<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>) | undefined;
}

interface IdempotencyEntry {
  expiresAt: number;
  promise: Promise<DocumentResult>;
}

/**
 * Core storage-agnostic document orchestration and repository write coordination service.
 */
export class GitDBEngine {
  private provider: StorageProvider;
  private controlProvider?: ControlPlaneRepoProvider | undefined;
  private repoConfig: RepoConfigFile;
  private settings: RepoSettingsFile;
  private readonly schemas: SchemaRegistry;
  private readonly locks: KeyedAsyncLockManager;
  private readonly coordinator: RepoCommitCoordinator;
  private readonly cache?: DocumentCachePort | undefined;
  private readonly hooks: EngineHooks;
  private readonly idempotencyCache = new Map<string, IdempotencyEntry>();
  private readonly maxIdempotencyEntries = 256;
  private readonly idempotencyTtlMs = 5 * 60_000;

  constructor(deps: {
    provider: StorageProvider;
    controlProvider?: ControlPlaneRepoProvider | undefined;
    repoConfig: RepoConfigFile;
    settings: RepoSettingsFile;
    schemas: SchemaRegistry;
    locks: KeyedAsyncLockManager;
    coordinator: RepoCommitCoordinator;
    cache?: DocumentCachePort | undefined;
    hooks?: EngineHooks | undefined;
  }) {
    this.provider = deps.provider;
    this.controlProvider = deps.controlProvider;
    this.repoConfig = deps.repoConfig;
    this.settings = deps.settings;
    this.schemas = deps.schemas;
    this.locks = deps.locks;
    this.coordinator = deps.coordinator;
    this.cache = deps.cache;
    this.hooks = deps.hooks ?? {};
  }

  public setProvider(provider: StorageProvider, controlProvider?: ControlPlaneRepoProvider): void {
    this.provider = provider;
    if (controlProvider) {
      this.controlProvider = controlProvider;
    }
  }

  public updateConfig(repoConfig: RepoConfigFile, settings: RepoSettingsFile): void {
    this.repoConfig = repoConfig;
    this.settings = settings;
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

  private derivePath(collection: string, id: string): string {
    try {
      return documentPath(collection, id, this.getLayout(), this.getCollectionsRoot());
    } catch (err) {
      if (err instanceof SchemaValidationError) {
        throw new ValidationError(err.message, { issues: err.issues }, err);
      }
      throw err;
    }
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
    options: { idempotencyKey?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<DocumentResult> {
    const validCollection = this.validateCollection(collection);

    if (options.idempotencyKey) {
      const cacheKey = `${validCollection}:${options.idempotencyKey}`;
      const now = Date.now();
      const existing = this.idempotencyCache.get(cacheKey);
      if (existing && existing.expiresAt > now) {
        return existing.promise;
      }

      const promise = this.executeCreate(validCollection, rawPayload, options.signal).catch(
        (err: unknown) => {
          // Do not cache failed/unknown creates beyond failure unless reconciled separately.
          this.idempotencyCache.delete(cacheKey);
          throw err;
        }
      );

      this.storeIdempotencyEntry(cacheKey, now + this.idempotencyTtlMs, promise);
      return promise;
    }

    return this.executeCreate(validCollection, rawPayload, options.signal);
  }

  private storeIdempotencyEntry(
    key: string,
    expiresAt: number,
    promise: Promise<DocumentResult>
  ): void {
    const now = Date.now();
    for (const [k, entry] of this.idempotencyCache) {
      if (entry.expiresAt <= now) {
        this.idempotencyCache.delete(k);
      }
    }
    while (this.idempotencyCache.size >= this.maxIdempotencyEntries) {
      const oldestKey = this.idempotencyCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.idempotencyCache.delete(oldestKey);
    }
    this.idempotencyCache.set(key, { expiresAt, promise });
  }

  private async executeCreate(
    collection: string,
    rawPayload: unknown,
    signal?: AbortSignal
  ): Promise<DocumentResult> {
    const schema = this.schemas.get(collection);
    const bounds = this.getPayloadBounds();
    const userFields = this.requireValid(validateCreate(schema, rawPayload, bounds));

    const id = generateObjectId();
    const nowIso = new Date().toISOString();
    const document: Record<string, unknown> = {
      _id: id,
      ...userFields,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const path = this.derivePath(collection, id);

    const committed = await this.coordinator.runExclusive(
      () =>
        this.provider.putDocument(
          path,
          document,
          { kind: 'absent' },
          { commitMessage: `gitdb: create ${collection}/${id}`, signal }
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
   * Checks whether an uncertain/timed-out write for a known ID actually persisted remotely.
   */
  public async reconcileDocument(
    collection: string,
    id: string,
    signal?: AbortSignal
  ): Promise<DocumentResult | null> {
    const path = this.derivePath(collection, id);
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
    options: { bypassCache?: boolean | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<DocumentResult | null> {
    const path = this.derivePath(collection, id);

    if (!options.bypassCache) {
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

    const fetchFn = async (): Promise<StoredDocument | null> => {
      const doc = await this.provider.getDocument(path, options.signal);
      if (doc) {
        this.cache?.set(doc);
      } else {
        this.cache?.invalidate(path);
      }
      return doc;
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
    options: { expectedRevision?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<DocumentResult> {
    return this.mutateDocument(collection, id, 'patch', rawPatch, options);
  }

  public async replaceDocument(
    collection: string,
    id: string,
    rawPayload: unknown,
    options: { expectedRevision?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<DocumentResult> {
    return this.mutateDocument(collection, id, 'put', rawPayload, options);
  }

  private async mutateDocument(
    collection: string,
    id: string,
    mode: 'patch' | 'put',
    rawPayload: unknown,
    options: { expectedRevision?: string | undefined; signal?: AbortSignal | undefined }
  ): Promise<DocumentResult> {
    const validCollection = this.validateCollection(collection);
    const path = this.derivePath(validCollection, id);

    if (this.settings.limits.requireIfMatch && !options.expectedRevision) {
      throw new PreconditionFailedError(
        'Revision precondition (If-Match) is required for document updates.'
      );
    }

    const schema = this.schemas.get(validCollection);
    const bounds = this.getPayloadBounds();

    // Validate caller payload upfront before acquiring lock/reading upstream.
    const validatedInput =
      mode === 'patch'
        ? this.requireValid(validatePatch(schema, rawPayload, { existingId: id, ...bounds }))
        : this.requireValid(validateReplace(schema, rawPayload, { existingId: id, ...bounds }));

    if (mode === 'patch' && Object.keys(validatedInput).length === 0) {
      throw new ValidationError('PATCH payload must include at least one updatable field.');
    }

    const lockKey = `${validCollection}:${id}`;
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
              { commitMessage: `gitdb: ${mode} ${validCollection}/${id}`, signal: options.signal }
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
    options: { expectedRevision?: string | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<DeleteResult> {
    const validCollection = this.validateCollection(collection);
    const path = this.derivePath(validCollection, id);

    if (this.settings.limits.requireIfMatch && !options.expectedRevision) {
      throw new PreconditionFailedError(
        'Revision precondition (If-Match) is required for document deletion.'
      );
    }

    const lockKey = `${validCollection}:${id}`;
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
              commitMessage: `gitdb: delete ${validCollection}/${id}`,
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
      cursor?: string | undefined;
      limit?: number | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<ListDocumentsResult> {
    const validCollection = this.validateCollection(collection);
    const maxLimit = this.settings.limits.maxListLimit;
    const defaultLimit = this.settings.limits.defaultListLimit;
    const limit = Math.max(1, Math.min(options.limit ?? defaultLimit, maxLimit));

    const prefix = `${this.getCollectionsRoot()}/${validCollection}`;
    const res = await this.provider.listPaths(prefix, options.cursor, limit, options.signal);

    const items: ListDocumentsItem[] = [];
    for (const p of res.paths) {
      const parsed = parseDocumentPath(p, this.getLayout(), this.getCollectionsRoot());
      if (!parsed) continue;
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
