import type { DocumentCachePort } from '../engine.js';
import type {
  BatchCommitOptions,
  BatchCommitResult,
  CommitBatchOperation,
  CommitResult,
  DeleteResult,
  ListPathsResult,
  ProviderHealth,
  RepositoryHead,
  RepositoryTreeResult,
  StorageProvider,
  StoredDocument,
  TreeInspectionProvider,
  WriteOperationOptions,
  WritePrecondition,
} from '../storage/provider.js';
import { BoundedMetadataIndex, type BoundedMetadataStats } from './bounded-index.js';

export interface ReconcileSummary {
  changed: boolean;
  commitSha: string;
  treeSha: string;
  treeRequests: number;
  invalidatedPaths: string[];
  deletedPaths: string[];
  controlPlaneChangedPaths: string[];
}

export interface ObservedCommitEvent {
  kind: 'put' | 'delete';
  path: string;
  revision?: string | undefined;
  commitSha?: string | undefined;
  treeSha?: string | undefined;
}

export interface RepositoryStateTrackerOptions {
  provider: StorageProvider & TreeInspectionProvider;
  cache?: (DocumentCachePort & { peekRevision?(path: string): string | undefined }) | undefined;
  maxMetadataBytes?: number | undefined;
  maxTreeRequestsPerSync?: number | undefined;
  onControlPlaneChanges?: ((changedPaths: string[]) => Promise<void> | void) | undefined;
}

function normalizeDirKey(dir: string): string {
  const clean = dir.replace(/^\/+|\/+$/g, '');
  return clean === '' ? '__root__' : clean;
}

function isDirectChild(parentDir: string, candidatePath: string): boolean {
  if (!parentDir) {
    return candidatePath !== '__root__' && !candidatePath.includes('/');
  }
  const prefix = `${parentDir}/`;
  if (!candidatePath.startsWith(prefix)) return false;
  const remainder = candidatePath.slice(prefix.length);
  return remainder.length > 0 && !remainder.includes('/');
}

/**
 * Tracks remote repository commit/tree/blob SHAs within bounded memory and performs
 * hierarchical subtree diffs so unchanged buckets are never fetched.
 */
export class RepositoryStateTracker {
  private readonly provider: StorageProvider & TreeInspectionProvider;
  private readonly cache?:
    (DocumentCachePort & { peekRevision?(path: string): string | undefined }) | undefined;
  private readonly treeIndex: BoundedMetadataIndex;
  private readonly blobIndex: BoundedMetadataIndex;
  private readonly maxTreeRequestsPerSync: number;
  private readonly onControlPlaneChanges?:
    ((changedPaths: string[]) => Promise<void> | void) | undefined;

  private observedCommitSha?: string | undefined;
  private observedRootTreeSha?: string | undefined;
  private lastSyncAt?: string | undefined;
  private lastSyncError?: string | undefined;

  constructor(options: RepositoryStateTrackerOptions) {
    this.provider = options.provider;
    this.cache = options.cache;
    const totalMaxBytes = Math.max(0, Math.floor(options.maxMetadataBytes ?? 8 * 1024 * 1024));
    const treeBudget = Math.floor(totalMaxBytes * 0.25);
    const blobBudget = totalMaxBytes - treeBudget;
    this.treeIndex = new BoundedMetadataIndex(treeBudget);
    this.blobIndex = new BoundedMetadataIndex(blobBudget);
    this.maxTreeRequestsPerSync = Math.max(1, options.maxTreeRequestsPerSync ?? 512);
    this.onControlPlaneChanges = options.onControlPlaneChanges;
  }

  public recordLocalCommit(event: ObservedCommitEvent): void {
    if (event.commitSha) {
      this.observedCommitSha = event.commitSha;
    }
    if (event.treeSha) {
      this.observedRootTreeSha = event.treeSha;
      this.treeIndex.setSha(normalizeDirKey(''), event.treeSha);
    }
    if (event.kind === 'put' && event.revision) {
      this.blobIndex.setSha(event.path, event.revision);
    } else if (event.kind === 'delete') {
      this.blobIndex.delete(event.path);
    }
  }

  public recordLocalBatchCommit(result: BatchCommitResult): void {
    this.observedCommitSha = result.commitSha;
    this.observedRootTreeSha = result.treeSha;
    this.treeIndex.setSha(normalizeDirKey(''), result.treeSha);
    for (const [path, revision] of Object.entries(result.revisions)) {
      this.blobIndex.setSha(path, revision);
    }
    for (const deletedPath of result.deletedPaths) {
      this.blobIndex.delete(deletedPath);
    }
  }

  public reset(): void {
    this.observedCommitSha = undefined;
    this.observedRootTreeSha = undefined;
    this.lastSyncAt = undefined;
    this.lastSyncError = undefined;
    this.treeIndex.clear();
    this.blobIndex.clear();
  }

  public resizeMetadataBudget(maxTotalBytes: number): {
    treeEvictions: number;
    blobEvictions: number;
  } {
    const clean = Math.max(0, Math.floor(maxTotalBytes));
    const treeBudget = Math.floor(clean * 0.25);
    const blobBudget = clean - treeBudget;
    return {
      treeEvictions: this.treeIndex.resize(treeBudget),
      blobEvictions: this.blobIndex.resize(blobBudget),
    };
  }

  public trimToRatio(ratio: number): number {
    return this.treeIndex.trimToRatio(ratio) + this.blobIndex.trimToRatio(ratio);
  }

  public getStats(): {
    observedCommitSha?: string | undefined;
    observedRootTreeSha?: string | undefined;
    lastSyncAt?: string | undefined;
    lastSyncError?: string | undefined;
    index: BoundedMetadataStats;
  } {
    const t = this.treeIndex.getStats();
    const b = this.blobIndex.getStats();
    return {
      observedCommitSha: this.observedCommitSha,
      observedRootTreeSha: this.observedRootTreeSha,
      lastSyncAt: this.lastSyncAt,
      lastSyncError: this.lastSyncError,
      index: {
        bytes: t.bytes + b.bytes,
        maxBytes: t.maxBytes + b.maxBytes,
        entries: t.entries + b.entries,
        evictions: t.evictions + b.evictions,
      },
    };
  }

  public getTreeIndex(): BoundedMetadataIndex {
    return this.treeIndex;
  }

  public getBlobIndex(): BoundedMetadataIndex {
    return this.blobIndex;
  }

  /**
   * Wraps a `StorageProvider` so all successful local commits automatically update tracked SHAs.
   */
  public wrapStorageProvider(inner: StorageProvider): StorageProvider {
    return {
      getDocument: (path: string, signal?: AbortSignal): Promise<StoredDocument | null> =>
        inner.getDocument(path, signal),
      putDocument: async (
        path: string,
        value: Record<string, unknown>,
        precondition: WritePrecondition,
        options?: WriteOperationOptions
      ): Promise<CommitResult> => {
        const res = await inner.putDocument(path, value, precondition, options);
        this.recordLocalCommit({
          kind: 'put',
          path,
          revision: res.revision,
          commitSha: res.commitSha,
          treeSha: res.treeSha,
        });
        return res;
      },
      deleteDocument: async (
        path: string,
        expectedRevision: string,
        options?: WriteOperationOptions
      ): Promise<DeleteResult> => {
        const res = await inner.deleteDocument(path, expectedRevision, options);
        this.recordLocalCommit({
          kind: 'delete',
          path,
          commitSha: res.commitSha,
          treeSha: res.treeSha,
        });
        return res;
      },
      ...(inner.applyBatch
        ? {
            applyBatch: async (
              operations: readonly CommitBatchOperation[],
              options?: BatchCommitOptions
            ): Promise<BatchCommitResult> => {
              const res = await inner.applyBatch!(operations, options);
              this.recordLocalBatchCommit(res);
              return res;
            },
          }
        : {}),
      listPaths: (
        prefix: string,
        cursor?: string,
        limit?: number,
        signal?: AbortSignal
      ): Promise<ListPathsResult> => inner.listPaths(prefix, cursor, limit, signal),
      getRepositoryHead: (signal?: AbortSignal): Promise<RepositoryHead> =>
        inner.getRepositoryHead(signal),
      ...(typeof (inner as StorageProvider & Partial<TreeInspectionProvider>).getTree === 'function'
        ? {
            getTree: (
              treeSha: string,
              options?: { recursive?: boolean | undefined; signal?: AbortSignal | undefined }
            ): Promise<RepositoryTreeResult> =>
              (inner as StorageProvider & TreeInspectionProvider).getTree(treeSha, options),
          }
        : {}),
      health: (signal?: AbortSignal): Promise<ProviderHealth> => inner.health(signal),
    };
  }

  public async reconcileWithRemote(signal?: AbortSignal): Promise<ReconcileSummary> {
    try {
      const head = await this.provider.getRepositoryHead(signal);
      if (this.observedCommitSha === head.commitSha) {
        this.lastSyncAt = new Date().toISOString();
        this.lastSyncError = undefined;
        return {
          changed: false,
          commitSha: head.commitSha,
          treeSha: head.treeSha,
          treeRequests: 0,
          invalidatedPaths: [],
          deletedPaths: [],
          controlPlaneChangedPaths: [],
        };
      }

      const invalidatedSet = new Set<string>();
      const deletedSet = new Set<string>();
      const controlChangedSet = new Set<string>();
      let treeRequests = 0;

      // Fast baseline path when no trees have been indexed yet.
      if (!this.observedCommitSha && this.treeIndex.getStats().entries === 0) {
        treeRequests++;
        const recursive = await this.provider.getTree(head.treeSha, {
          recursive: true,
          signal,
        });
        if (!recursive.truncated) {
          this.treeIndex.setSha(normalizeDirKey(''), head.treeSha);
          for (const entry of recursive.entries) {
            if (entry.type === 'tree') {
              this.treeIndex.setSha(normalizeDirKey(entry.path), entry.sha);
            } else if (entry.type === 'blob') {
              const cachedRev = this.cache?.peekRevision?.(entry.path);
              if (cachedRev !== undefined && cachedRev !== entry.sha) {
                this.cache?.invalidate(entry.path);
                invalidatedSet.add(entry.path);
              }
              this.blobIndex.setSha(entry.path, entry.sha);
            }
          }
          this.observedCommitSha = head.commitSha;
          this.observedRootTreeSha = head.treeSha;
          this.lastSyncAt = new Date().toISOString();
          this.lastSyncError = undefined;
          return {
            changed: true,
            commitSha: head.commitSha,
            treeSha: head.treeSha,
            treeRequests,
            invalidatedPaths: Array.from(invalidatedSet),
            deletedPaths: [],
            controlPlaneChangedPaths: [],
          };
        }
      }

      // Hierarchical diff descending only into subtrees whose tree SHA changed.
      const queue: Array<{ dir: string; treeSha: string }> = [{ dir: '', treeSha: head.treeSha }];

      while (queue.length > 0 && treeRequests < this.maxTreeRequestsPerSync) {
        const current = queue.shift()!;
        const dirKey = normalizeDirKey(current.dir);
        const knownDirSha = this.treeIndex.peekSha(dirKey);

        if (knownDirSha !== undefined && knownDirSha === current.treeSha && current.dir !== '') {
          continue;
        }

        treeRequests++;
        const treeRes = await this.provider.getTree(current.treeSha, {
          recursive: false,
          signal,
        });
        this.treeIndex.setSha(dirKey, current.treeSha);

        const seenFiles = new Set<string>();
        const seenDirs = new Set<string>();

        for (const entry of treeRes.entries) {
          const childPath = current.dir ? `${current.dir}/${entry.path}` : entry.path;

          if (entry.type === 'tree') {
            seenDirs.add(childPath);
            const oldChildTreeSha = this.treeIndex.peekSha(normalizeDirKey(childPath));
            if (oldChildTreeSha !== entry.sha) {
              queue.push({ dir: childPath, treeSha: entry.sha });
            }
          } else if (entry.type === 'blob') {
            seenFiles.add(childPath);
            const oldBlobSha = this.blobIndex.peekSha(childPath);
            const cachedRev = this.cache?.peekRevision?.(childPath);

            const changedFromBaseline = oldBlobSha !== undefined && oldBlobSha !== entry.sha;
            const cacheStale = cachedRev !== undefined && cachedRev !== entry.sha;

            if (cacheStale || (changedFromBaseline && cachedRev === undefined)) {
              this.cache?.invalidate(childPath);
              invalidatedSet.add(childPath);
            }

            if (oldBlobSha !== entry.sha) {
              if (childPath.startsWith('.gitdb/')) {
                controlChangedSet.add(childPath);
              }
              this.blobIndex.setSha(childPath, entry.sha);
            }
          }
        }

        // Remove known files under `current.dir` that disappeared from this directory listing.
        const existingBlobs = this.blobIndex.keysWithPrefix(current.dir);
        for (const existingBlobPath of existingBlobs) {
          if (isDirectChild(current.dir, existingBlobPath) && !seenFiles.has(existingBlobPath)) {
            this.cache?.invalidate(existingBlobPath);
            this.blobIndex.delete(existingBlobPath);
            invalidatedSet.add(existingBlobPath);
            deletedSet.add(existingBlobPath);
            if (existingBlobPath.startsWith('.gitdb/')) {
              controlChangedSet.add(existingBlobPath);
            }
          }
        }

        // Remove known subdirectories under `current.dir` that disappeared completely.
        const existingDirs = this.treeIndex.keysWithPrefix(current.dir);
        for (const existingDirPath of existingDirs) {
          if (isDirectChild(current.dir, existingDirPath) && !seenDirs.has(existingDirPath)) {
            for (const removedBlob of this.blobIndex.keysWithPrefix(existingDirPath)) {
              this.cache?.invalidate(removedBlob);
              invalidatedSet.add(removedBlob);
              deletedSet.add(removedBlob);
              if (removedBlob.startsWith('.gitdb/')) {
                controlChangedSet.add(removedBlob);
              }
            }
            this.blobIndex.deletePrefix(existingDirPath);
            this.treeIndex.deletePrefix(existingDirPath);
          }
        }
      }

      const controlPlaneChangedPaths = Array.from(controlChangedSet).sort();
      if (controlPlaneChangedPaths.length > 0 && this.onControlPlaneChanges) {
        await this.onControlPlaneChanges(controlPlaneChangedPaths);
      }

      this.observedCommitSha = head.commitSha;
      this.observedRootTreeSha = head.treeSha;
      this.lastSyncAt = new Date().toISOString();
      this.lastSyncError = undefined;

      return {
        changed: true,
        commitSha: head.commitSha,
        treeSha: head.treeSha,
        treeRequests,
        invalidatedPaths: Array.from(invalidatedSet).sort(),
        deletedPaths: Array.from(deletedSet).sort(),
        controlPlaneChangedPaths,
      };
    } catch (err) {
      this.lastSyncError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }
}
