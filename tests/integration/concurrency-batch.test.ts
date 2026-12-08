import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  DocumentLRU,
  GitDBEngine,
  IdempotencyManager,
  KeyedAsyncLockManager,
  RepoCommitCoordinator,
  RepositoryStateTracker,
  SchemaRegistry,
  ScopedDocumentCache,
  type BatchCommitResult,
  type CommitBatchOperation,
  type CommitResult,
  type DeleteResult,
  type ListPathsResult,
  type ProviderHealth,
  type RepositoryHead,
  type RepositoryTreeResult,
  type StorageProvider,
  type StoredDocument,
  type TreeInspectionProvider,
  type WritePrecondition,
} from '../../packages/core/src/index.js';
import { validateBatchOperations } from '../../packages/core/src/storage/batch.js';

function sha(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

class InMemoryBatchProvider implements StorageProvider, TreeInspectionProvider {
  public readonly files = new Map<string, { revision: string; text: string }>();
  public headSeq = 1;
  public getDocumentCalls = 0;
  public getHeadCalls = 0;

  private get commitSha(): string {
    return sha(`commit-${this.headSeq}`);
  }

  private get treeSha(): string {
    return sha(`tree-${this.headSeq}`);
  }

  public simulateExternalPut(path: string, doc: Record<string, unknown>): string {
    this.headSeq += 1;
    const text = JSON.stringify(doc, null, 2) + '\n';
    const revision = sha(`${this.headSeq}:${text}`);
    this.files.set(path, { revision, text });
    return revision;
  }

  public getDocument(path: string): Promise<StoredDocument | null> {
    this.getDocumentCalls += 1;
    const rec = this.files.get(path);
    if (!rec) return Promise.resolve(null);
    const parsed = JSON.parse(rec.text) as Record<string, unknown>;
    return Promise.resolve({
      id: typeof parsed['_id'] === 'string' ? parsed['_id'] : path,
      path,
      revision: rec.revision,
      value: parsed,
    });
  }

  public putDocument(
    path: string,
    value: Record<string, unknown>,
    precondition: WritePrecondition
  ): Promise<CommitResult> {
    const existing = this.files.get(path);
    if (precondition.kind === 'absent' && existing) {
      return Promise.reject(new Error(`Already exists: ${path}`));
    }
    if (precondition.kind === 'revision' && existing?.revision !== precondition.revision) {
      return Promise.reject(new Error(`Revision mismatch: ${path}`));
    }
    this.headSeq += 1;
    const text = JSON.stringify(value, null, 2) + '\n';
    const revision = sha(`${this.headSeq}:${text}`);
    this.files.set(path, { revision, text });
    return Promise.resolve({
      revision,
      commitSha: this.commitSha,
      treeSha: this.treeSha,
    });
  }

  public deleteDocument(path: string, expectedRevision: string): Promise<DeleteResult> {
    const existing = this.files.get(path);
    if (!existing || existing.revision !== expectedRevision) {
      return Promise.reject(new Error(`Revision mismatch on delete: ${path}`));
    }
    this.headSeq += 1;
    this.files.delete(path);
    return Promise.resolve({
      deleted: true,
      commitSha: this.commitSha,
      treeSha: this.treeSha,
    });
  }

  public applyBatch(operations: readonly CommitBatchOperation[]): Promise<BatchCommitResult> {
    const normalized = validateBatchOperations(operations);
    this.headSeq += 1;
    const revisions: Record<string, string> = {};
    const deletedPaths: string[] = [];

    for (const op of normalized) {
      if (op.kind === 'put') {
        const rev = sha(`${this.headSeq}:${op.path}:${op.serializedContent}`);
        this.files.set(op.path, { revision: rev, text: op.serializedContent! });
        revisions[op.path] = rev;
      } else {
        this.files.delete(op.path);
        deletedPaths.push(op.path);
      }
    }

    return Promise.resolve({
      commitSha: this.commitSha,
      treeSha: this.treeSha,
      revisions,
      deletedPaths,
    });
  }

  public listPaths(prefix: string): Promise<ListPathsResult> {
    const clean = prefix.endsWith('/') ? prefix : `${prefix}/`;
    const paths = Array.from(this.files.keys())
      .filter((p) => p.startsWith(clean))
      .sort();
    return Promise.resolve({ paths });
  }

  public getRepositoryHead(): Promise<RepositoryHead> {
    this.getHeadCalls += 1;
    return Promise.resolve({ commitSha: this.commitSha, treeSha: this.treeSha });
  }

  public getTree(
    treeSha: string,
    _options?: { recursive?: boolean | undefined; signal?: AbortSignal | undefined }
  ): Promise<RepositoryTreeResult> {
    const entries = Array.from(this.files.entries()).map(([path, rec]) => ({
      path,
      type: 'blob' as const,
      sha: rec.revision,
    }));
    return Promise.resolve({ sha: treeSha, entries, truncated: false });
  }

  public health(): Promise<ProviderHealth> {
    return Promise.resolve({ ok: true, mode: 'github-api' });
  }
}

describe('Cross-document batch coherence, concurrency bursts & verify-head freshness (US-022)', () => {
  it('updates LRU + metadata tracker atomically on executeBatchDocuments and invalidates stale verify-head reads', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gitdb-batch-coherence-'));
    try {
      const rawProvider = new InMemoryBatchProvider();
      const lru = new DocumentLRU(4 * 1024 * 1024);
      const settings = createDefaultRepoSettings();
      settings.cache.freshnessPolicy = 'verify-head';

      const cache = new ScopedDocumentCache({
        lru,
        scopeKey: 'alice/test:main',
        freshnessPolicy: settings.cache.freshnessPolicy,
        ttlMs: settings.cache.ttlMs,
      });

      const tracker = new RepositoryStateTracker({
        provider: rawProvider,
        cache,
      });
      const provider = tracker.wrapStorageProvider(rawProvider);

      const engine = new GitDBEngine({
        provider,
        repoConfig: createDefaultRepoConfig(),
        settings,
        schemas: new SchemaRegistry(),
        locks: new KeyedAsyncLockManager(2_000),
        coordinator: new RepoCommitCoordinator(),
        cache,
        idempotency: new IdempotencyManager({ persistFilePath: join(dir, 'idempotency.json') }),
        hooks: {
          getObservedCommitSha: () => tracker.getStats().observedCommitSha,
          onRemoteHeadChanged: async (_sha, signal) => {
            await tracker.reconcileWithRemote(signal);
          },
        },
      });

      // Concurrent create bursts with mixed idempotent & unique docs
      const created = await Promise.all([
        engine.createDocument('items', { title: 'One', qty: 1 }, { idempotencyKey: 'k-1' }),
        engine.createDocument('items', { title: 'One', qty: 1 }, { idempotencyKey: 'k-1' }),
        engine.createDocument('items', { title: 'Two', qty: 2 }),
        engine.createDocument('items', { title: 'Three', qty: 3 }),
      ]);
      expect(created[0].document['_id']).toBe(created[1].document['_id']);

      const id1 = String(created[0].document['_id']);
      const _id2 = String(created[2].document['_id']);
      const id3 = String(created[3].document['_id']);
      const path1 = created[0].path;
      const path2 = created[2].path;
      const path3 = created[3].path;

      // Batch update doc1, create index side-file (cacheDocument: false), and delete doc2 atomically.
      const batchRes = await engine.executeBatchDocuments(
        [
          {
            operation: {
              kind: 'put',
              path: path1,
              content: { ...created[0].document, qty: 10 },
              precondition: { kind: 'revision', revision: created[0].revision },
            },
            docId: id1,
            document: { ...created[0].document, qty: 10 },
          },
          {
            operation: {
              kind: 'put',
              path: 'databases/default/indexes/items/by_title.json',
              content: { entries: 2 },
              precondition: { kind: 'any' },
            },
            cacheDocument: false,
          },
          {
            operation: {
              kind: 'delete',
              path: path2,
              expectedRevision: created[2].revision,
            },
          },
        ],
        { commitMessage: 'gitdb: atomic multi-file test' }
      );

      expect(tracker.getBlobIndex().peekSha(path1)).toBe(batchRes.revisions[path1]);
      expect(tracker.getBlobIndex().peekSha(path2)).toBeUndefined();
      expect(cache.peekRevision(path1)).toBe(batchRes.revisions[path1]);
      expect(cache.peekRevision(path2)).toBeUndefined();
      // Index side-file was NOT inserted into document LRU!
      expect(cache.peekRevision('databases/default/indexes/items/by_title.json')).toBeUndefined();

      // verify-head cache hit when remote HEAD has NOT moved (0 upstream getDocument calls)
      const beforeGets = rawProvider.getDocumentCalls;
      const cachedRead = await engine.getDocument('items', id1);
      expect(cachedRead?.document['qty']).toBe(10);
      expect(rawProvider.getDocumentCalls).toBe(beforeGets);
      expect(rawProvider.getHeadCalls).toBeGreaterThanOrEqual(1);

      // External out-of-band GitHub mutation on doc3 + doc1 advances HEAD.
      rawProvider.simulateExternalPut(path1, { ...created[0].document, qty: 99 });
      rawProvider.simulateExternalPut(path3, { ...created[3].document, qty: 33 });

      const freshRead1 = await engine.getDocument('items', id1);
      expect(freshRead1?.document['qty']).toBe(99);
      expect(rawProvider.getDocumentCalls).toBe(beforeGets + 1);

      const freshRead3 = await engine.getDocument('items', id3);
      expect(freshRead3?.document['qty']).toBe(33);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
