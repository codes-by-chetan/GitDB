import { describe, expect, it, vi } from 'vitest';
import { Schema } from '@gitdb/schema';
import {
  BoundedMetadataIndex,
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  DocumentLRU,
  GitDBEngine,
  KeyedAsyncLockManager,
  RepoCommitCoordinator,
  RepositoryStateTracker,
  SchemaRegistry,
  ScopedDocumentCache,
  type CommitResult,
  type DeleteResult,
  type ListPathsResult,
  type ProviderHealth,
  type RepositoryHead,
  type RepositoryTreeEntry,
  type RepositoryTreeResult,
  type StorageProvider,
  type StoredDocument,
  type TreeInspectionProvider,
  type WritePrecondition,
} from '../src/index.js';

function hexSha(seed: number, prefix = 'a'): string {
  const hex = seed.toString(16).padStart(8, '0');
  return `${prefix.repeat(32)}${hex}`;
}

class MockHierarchicalRepo implements StorageProvider, TreeInspectionProvider {
  public headCommitSha = hexSha(1, 'c');
  public rootTreeSha = hexSha(1, 'f');
  public readonly trees = new Map<string, RepositoryTreeEntry[]>();
  public readonly blobs = new Map<string, { sha: string; doc: Record<string, unknown> }>();
  public treeCallCount = 0;

  public async getDocument(path: string): Promise<StoredDocument | null> {
    await Promise.resolve();
    const entry = this.blobs.get(path);
    if (!entry) return null;
    const id = path.split('/').pop()!.replace('.json', '');
    return {
      id,
      path,
      revision: entry.sha,
      observedCommitSha: this.headCommitSha,
      value: structuredClone(entry.doc),
    };
  }

  public async putDocument(
    path: string,
    value: Record<string, unknown>,
    _precondition: WritePrecondition
  ): Promise<CommitResult> {
    await Promise.resolve();
    const blobSha = hexSha(this.blobs.size + 1000, 'b');
    this.headCommitSha = hexSha(9000, 'c');
    this.rootTreeSha = hexSha(9000, 'f');
    this.blobs.set(path, { sha: blobSha, doc: structuredClone(value) });
    return { revision: blobSha, commitSha: this.headCommitSha, treeSha: this.rootTreeSha };
  }

  public async deleteDocument(path: string): Promise<DeleteResult> {
    await Promise.resolve();
    this.blobs.delete(path);
    this.headCommitSha = hexSha(9001, 'c');
    this.rootTreeSha = hexSha(9001, 'f');
    return { commitSha: this.headCommitSha, treeSha: this.rootTreeSha };
  }

  public async listPaths(prefix: string): Promise<ListPathsResult> {
    await Promise.resolve();
    return {
      paths: Array.from(this.blobs.keys()).filter((k) => k.startsWith(prefix)),
    };
  }

  public async getRepositoryHead(): Promise<RepositoryHead> {
    await Promise.resolve();
    return { commitSha: this.headCommitSha, treeSha: this.rootTreeSha };
  }

  public async getTree(
    treeSha: string,
    options?: { recursive?: boolean | undefined }
  ): Promise<RepositoryTreeResult> {
    await Promise.resolve();
    this.treeCallCount++;
    if (options?.recursive) {
      // Simulate truncated recursive tree so hierarchical traversal is exercised cleanly.
      return {
        sha: treeSha,
        truncated: true,
        entries: [],
      };
    }
    return {
      sha: treeSha,
      truncated: false,
      entries: this.trees.get(treeSha) ?? [],
    };
  }

  public async health(): Promise<ProviderHealth> {
    await Promise.resolve();
    return { ok: true };
  }
}

describe('BoundedMetadataIndex and RepositoryStateTracker', () => {
  it('encodes 40-char SHA-1 as 20-byte Uint8Array digests and enforces LRU byte caps + resize', () => {
    const index = new BoundedMetadataIndex(260); // room for ~2 entries (~120-130 bytes each)
    const sha1 = '0123456789abcdef0123456789abcdef01234567';
    const sha2 = 'fedcba9876543210fedcba9876543210fedcba98';
    const sha3 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    expect(index.setSha('collections/users/aa/1.json', sha1)).toBe(true);
    expect(index.setSha('collections/users/bb/2.json', sha2)).toBe(true);
    expect(index.getStats().entries).toBe(2);

    // Touch key 1 so key 2 becomes LRU
    expect(index.getSha('collections/users/aa/1.json')).toBe(sha1);

    // Adding key 3 evicts key 2
    expect(index.setSha('collections/users/cc/3.json', sha3)).toBe(true);
    expect(index.getSha('collections/users/bb/2.json')).toBeUndefined();
    expect(index.getSha('collections/users/aa/1.json')).toBe(sha1);
    expect(index.getSha('collections/users/cc/3.json')).toBe(sha3);
    expect(index.getStats().bytes).toBeLessThanOrEqual(260);
    expect(index.getStats().evictions).toBe(1);

    // Trim / resize
    index.trimToRatio(0.5);
    expect(index.getStats().bytes).toBeLessThanOrEqual(130);
    index.resize(0);
    expect(index.getStats().entries).toBe(0);
  });

  it('skips trees on unchanged HEAD and descends only 1 changed bucket out of 256', async () => {
    const repo = new MockHierarchicalRepo();
    const bucketEntries: RepositoryTreeEntry[] = [];

    for (let i = 0; i < 256; i++) {
      const bucketName = i.toString(16).padStart(2, '0');
      const bucketTreeSha = hexSha(2000 + i, 'd');
      const docPath = `collections/users/${bucketName}/${hexSha(3000 + i).slice(0, 24)}.json`;
      const docId = hexSha(3000 + i).slice(0, 24);
      const blobSha = hexSha(4000 + i, 'e');

      repo.blobs.set(docPath, { sha: blobSha, doc: { _id: docId, name: `U${i}` } });
      repo.trees.set(bucketTreeSha, [{ path: `${docId}.json`, type: 'blob', sha: blobSha }]);
      bucketEntries.push({ path: bucketName, type: 'tree', sha: bucketTreeSha });
    }

    const usersTreeSha = hexSha(100, '9');
    const collectionsTreeSha = hexSha(101, '8');
    repo.trees.set(usersTreeSha, bucketEntries);
    repo.trees.set(collectionsTreeSha, [{ path: 'users', type: 'tree', sha: usersTreeSha }]);
    repo.trees.set(repo.rootTreeSha, [
      { path: 'collections', type: 'tree', sha: collectionsTreeSha },
    ]);

    const lru = new DocumentLRU(2 * 1024 * 1024);
    const cache = new ScopedDocumentCache({
      lru,
      scopeKey: 'alice/data:main',
      freshnessPolicy: 'bounded-ttl',
      ttlMs: 60_000,
    });
    const onControlPlaneChanges = vi.fn();
    const tracker = new RepositoryStateTracker({
      provider: repo,
      cache,
      maxMetadataBytes: 4 * 1024 * 1024,
      onControlPlaneChanges,
    });

    // Populate cache for bucket 00 and bucket 0a
    const doc00 = `collections/users/00/${hexSha(3000).slice(0, 24)}.json`;
    const doc0a = `collections/users/0a/${hexSha(3010).slice(0, 24)}.json`;
    cache.set((await repo.getDocument(doc00))!);
    cache.set((await repo.getDocument(doc0a))!);

    // Initial baseline sync
    const initial = await tracker.reconcileWithRemote();
    expect(initial.changed).toBe(true);
    expect(initial.treeRequests).toBeGreaterThan(256);

    // Repeat reconcile with unchanged commitSha -> 0 tree calls
    repo.treeCallCount = 0;
    const noop = await tracker.reconcileWithRemote();
    expect(noop.changed).toBe(false);
    expect(noop.treeRequests).toBe(0);
    expect(repo.treeCallCount).toBe(0);

    // Externally mutate ONLY 1 document in bucket 0a plus .gitdb/settings.json
    const newBlob0a = hexSha(7777, 'e');
    const id0a = hexSha(3010).slice(0, 24);
    repo.blobs.set(doc0a, { sha: newBlob0a, doc: { _id: id0a, name: 'ExternalEdit' } });
    const newBucket0aTreeSha = hexSha(8881, 'd');
    repo.trees.set(newBucket0aTreeSha, [{ path: `${id0a}.json`, type: 'blob', sha: newBlob0a }]);

    const updatedBuckets = bucketEntries.map((entry) =>
      entry.path === '0a' ? { ...entry, sha: newBucket0aTreeSha } : entry
    );
    const newUsersTreeSha = hexSha(8882, '9');
    const newCollectionsTreeSha = hexSha(8883, '8');
    const newGitdbTreeSha = hexSha(8884, '7');
    const newRootTreeSha = hexSha(8885, 'f');

    repo.trees.set(newUsersTreeSha, updatedBuckets);
    repo.trees.set(newCollectionsTreeSha, [{ path: 'users', type: 'tree', sha: newUsersTreeSha }]);
    repo.trees.set(newGitdbTreeSha, [
      { path: 'settings.json', type: 'blob', sha: hexSha(8886, '5') },
    ]);
    repo.trees.set(newRootTreeSha, [
      { path: 'collections', type: 'tree', sha: newCollectionsTreeSha },
      { path: '.gitdb', type: 'tree', sha: newGitdbTreeSha },
    ]);
    repo.headCommitSha = hexSha(8889, 'c');
    repo.rootTreeSha = newRootTreeSha;

    repo.treeCallCount = 0;
    const diff = await tracker.reconcileWithRemote();
    expect(diff.changed).toBe(true);
    // Descends only: root + collections + users + bucket 0a + .gitdb = 5 tree calls (NOT 259!)
    expect(diff.treeRequests).toBe(5);
    expect(repo.treeCallCount).toBe(5);
    expect(diff.invalidatedPaths).toContain(doc0a);
    expect(diff.invalidatedPaths).not.toContain(doc00);
    expect(diff.controlPlaneChangedPaths).toEqual(['.gitdb/settings.json']);
    expect(onControlPlaneChanges).toHaveBeenCalledWith(['.gitdb/settings.json']);

    // Unchanged doc 00 remains cached, mutated doc 0a is evicted
    expect(cache.get(doc00)).toBeDefined();
    expect(cache.get(doc0a)).toBeUndefined();
  });

  it('does not trigger false remote invalidation after self-authored commits', async () => {
    const repo = new MockHierarchicalRepo();
    const lru = new DocumentLRU(1024 * 1024);
    const cache = new ScopedDocumentCache({
      lru,
      scopeKey: 'alice/data:main',
      freshnessPolicy: 'bounded-ttl',
      ttlMs: 60_000,
    });
    const tracker = new RepositoryStateTracker({ provider: repo, cache });
    const schemas = new SchemaRegistry();
    schemas.set('users', new Schema({ name: { type: String, required: true } }));

    const engine = new GitDBEngine({
      provider: tracker.wrapStorageProvider(repo),
      repoConfig: createDefaultRepoConfig(),
      settings: createDefaultRepoSettings(),
      schemas,
      locks: new KeyedAsyncLockManager(),
      coordinator: new RepoCommitCoordinator(),
      cache,
    });

    const created = await engine.createDocument('users', { name: 'Ada' });
    repo.treeCallCount = 0;

    // Next reconcile sees identical commitSha recorded from createDocument -> 0 tree calls
    const res = await tracker.reconcileWithRemote();
    expect(res.changed).toBe(false);
    expect(res.treeRequests).toBe(0);
    expect(cache.get(created.path)?.revision).toBe(created.revision);
  });
});
