import { createHash } from 'node:crypto';
import { Schema, secondaryIndexManifestPath } from '@gitdb/schema';
import { describe, expect, it } from 'vitest';
import {
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  DocumentLRU,
  GitDBEngine,
  KeyedAsyncLockManager,
  RepoCommitCoordinator,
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
} from '../src/index.js';
import { canonicalIndexKey } from '../src/indexes/unique-keys.js';
import { validateBatchOperations } from '../src/storage/batch.js';

function sha(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

class InMemorySecondaryProvider implements StorageProvider, TreeInspectionProvider {
  public readonly files = new Map<string, { revision: string; text: string }>();
  public listPathsCalls = 0;
  public getDocCalls = 0;
  private seq = 1;

  private get commitSha(): string {
    return sha(`commit-${this.seq}`);
  }

  private get treeSha(): string {
    return sha(`tree-${this.seq}`);
  }

  public getDocument(path: string): Promise<StoredDocument | null> {
    this.getDocCalls += 1;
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
    this.seq += 1;
    const text = JSON.stringify(value, null, 2) + '\n';
    const revision = sha(`${this.seq}:${text}`);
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
      return Promise.reject(new Error(`Delete mismatch: ${path}`));
    }
    this.seq += 1;
    this.files.delete(path);
    return Promise.resolve({
      commitSha: this.commitSha,
      treeSha: this.treeSha,
    });
  }

  public applyBatch(operations: readonly CommitBatchOperation[]): Promise<BatchCommitResult> {
    const normalized = validateBatchOperations(operations);
    this.seq += 1;
    const revisions: Record<string, string> = {};
    const deletedPaths: string[] = [];

    for (const op of normalized) {
      if (op.kind === 'put') {
        const text = op.serializedContent ?? '';
        const bytes = Buffer.from(text, 'utf8');
        const rev = createHash('sha1')
          .update(`blob ${bytes.byteLength}\0`)
          .update(bytes)
          .digest('hex');
        this.files.set(op.path, { revision: rev, text });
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
    this.listPathsCalls += 1;
    const clean = prefix.endsWith('/') ? prefix : `${prefix}/`;
    const paths = Array.from(this.files.keys())
      .filter((p) => p.startsWith(clean))
      .sort();
    return Promise.resolve({ paths });
  }

  public getRepositoryHead(): Promise<RepositoryHead> {
    return Promise.resolve({ commitSha: this.commitSha, treeSha: this.treeSha });
  }

  public getTree(
    treeSha: string,
    options?: { recursive?: boolean | undefined }
  ): Promise<RepositoryTreeResult> {
    const recursive = Boolean(options?.recursive);
    // Support stepping from root down to subtree or listing recursively cleanly
    const prefix = this.subtreePrefixMap.get(treeSha) ?? '';
    const normPrefix = prefix ? `${prefix}/` : '';
    const entries: Array<{ path: string; type: 'blob' | 'tree'; sha: string }> = [];
    const seen = new Set<string>();
    for (const [f, rec] of this.files.entries()) {
      if (!f.startsWith(normPrefix)) continue;
      const rel = f.slice(normPrefix.length);
      if (recursive) {
        entries.push({ path: rel, type: 'blob', sha: rec.revision });
        continue;
      }
      const slash = rel.indexOf('/');
      if (slash < 0) {
        entries.push({ path: rel, type: 'blob', sha: rec.revision });
      } else {
        const sub = rel.slice(0, slash);
        const fullSub = `${normPrefix}${sub}`;
        if (!seen.has(fullSub)) {
          seen.add(fullSub);
          const subSha = sha(`sub:${treeSha}:${fullSub}`);
          this.subtreePrefixMap.set(subSha, fullSub);
          entries.push({ path: sub, type: 'tree', sha: subSha });
        }
      }
    }
    return Promise.resolve({ sha: treeSha, entries, truncated: false });
  }

  private readonly subtreePrefixMap = new Map<string, string>();

  public health(): Promise<ProviderHealth> {
    return Promise.resolve({ ok: true });
  }
}

describe('Bounded Secondary Index Buckets, Pagination & Rebuild (TASK-086)', () => {
  it('spills across 500-entry bucket pages, resolves all IDs without listPaths(), updates/deletes cleanly, and rebuilds', async () => {
    const provider = new InMemorySecondaryProvider();
    const schemas = new SchemaRegistry();
    const memberSchema = new Schema({
      name: { type: String, required: true },
      role: { type: String, required: true, index: true },
      bio: { type: String, default: '' },
    });
    schemas.set('members', memberSchema);

    const settings = createDefaultRepoSettings();
    settings.limits.maxListLimit = 200;
    const cache = new ScopedDocumentCache({
      lru: new DocumentLRU(4 * 1024 * 1024),
      scopeKey: 'sec-test:main',
      freshnessPolicy: 'bounded-ttl',
      ttlMs: 60_000,
    });

    const engine = new GitDBEngine({
      provider,
      repoConfig: createDefaultRepoConfig(),
      settings,
      schemas,
      locks: new KeyedAsyncLockManager(5_000),
      coordinator: new RepoCommitCoordinator(),
      cache,
    });

    // Create 600 docs: 550 with role='member' (spills across page 1 [500] and page 2 [50]), 50 with role='admin'
    const batchIds: string[] = [];
    for (let i = 0; i < 600; i++) {
      const role = i < 550 ? 'member' : 'admin';
      const created = await engine.createDocument('members', {
        name: `User ${i}`,
        role,
        bio: 'initial',
      });
      batchIds.push(String(created.document['_id']));
    }

    const roleIdx = memberSchema.getSecondaryIndexes()[0]!;
    const memberKey = canonicalIndexKey({ role: 'member' }, roleIdx)!;
    const manifestPath = secondaryIndexManifestPath(
      'default',
      'members',
      roleIdx.name,
      memberKey.keyHash
    );
    const manifestDoc = await provider.getDocument(manifestPath);
    expect(manifestDoc).not.toBeNull();
    expect(manifestDoc!.value['totalCount']).toBe(550);
    expect(manifestDoc!.value['pages']).toEqual([1, 2]);
    expect(manifestDoc!.value['pageCounts']).toEqual({ '1': 500, '2': 50 });

    // Paginate all 550 'member' docs strictly via indexed lookup without calling listPaths()
    provider.listPathsCalls = 0;
    const seenMemberIds = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await engine.lookupDocuments('members', {
        filter: { role: 'member' },
        cursor,
        limit: 150,
      });
      expect(page.indexed).toBe(true);
      expect(page.indexType).toBe('secondary');
      expect(page.totalCount).toBe(550);
      for (const item of page.items) {
        seenMemberIds.add(String(item.document['_id']));
      }
      cursor = page.nextCursor;
    } while (cursor);

    expect(provider.listPathsCalls).toBe(0);
    expect(seenMemberIds.size).toBe(550);

    // Patching non-indexed field performs zero secondary bucket reads/writes (only 1 doc read inside mutateDocument)
    const firstMemberId = batchIds[0]!;
    const firstMember = await engine.getDocument('members', firstMemberId);
    const callsBeforeBioPatch = provider.getDocCalls;
    await engine.patchDocument(
      'members',
      firstMemberId,
      { bio: 'updated-only-bio' },
      { expectedRevision: firstMember!.revision }
    );
    expect(provider.getDocCalls - callsBeforeBioPatch).toBe(1);

    // Patching indexed field moves ID from member (550->549) to admin (50->51)
    const afterBio = await engine.getDocument('members', firstMemberId);
    const promoted = await engine.patchDocument(
      'members',
      firstMemberId,
      { role: 'admin' },
      { expectedRevision: afterBio!.revision }
    );
    const memberLookupAfterMove = await engine.lookupDocuments('members', {
      filter: { role: 'member' },
      limit: 10,
    });
    const adminLookupAfterMove = await engine.lookupDocuments('members', {
      filter: { role: 'admin' },
      limit: 100,
    });
    expect(memberLookupAfterMove.totalCount).toBe(549);
    expect(adminLookupAfterMove.totalCount).toBe(51);

    // Delete moved admin doc -> admin bucket returns to 50
    await engine.deleteDocument('members', firstMemberId, {
      expectedRevision: promoted.revision,
    });
    const adminLookupAfterDelete = await engine.lookupDocuments('members', {
      filter: { role: 'admin' },
      limit: 100,
    });
    expect(adminLookupAfterDelete.totalCount).toBe(50);

    // Delete manifest + inject stale secondary file, then dryRun & rebuild cleanly
    provider.files.delete(manifestPath);
    const staleIdxPath = `.gitdb/databases/default/indexes/members/idx_role_1/ff/${'f'.repeat(64)}_p1.json`;
    provider.files.set(staleIdxPath, {
      revision: sha('stale'),
      text: JSON.stringify({ entries: [] }),
    });

    const dry = await engine.rebuildUniqueIndexes('members', { dryRun: true });
    expect(dry.missingMarkers).toContain(manifestPath);
    expect(dry.staleMarkers).toContain(staleIdxPath);

    const rebuilt = await engine.rebuildUniqueIndexes('members');
    expect(rebuilt.rebuilt).toBe(true);
    expect(provider.files.has(staleIdxPath)).toBe(false);
    expect(provider.files.has(manifestPath)).toBe(true);
  });
});
