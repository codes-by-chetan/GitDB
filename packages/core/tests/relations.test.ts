import { createHash } from 'node:crypto';
import {
  generateObjectId,
  reverseRelationOverflowPath,
  reverseRelationPath,
  Schema,
  sha256Hex,
} from '@gitdb/schema';
import { describe, expect, it } from 'vitest';
import {
  CascadeLimitError,
  DEFAULT_SECONDARY_BUCKET_PAGE_SIZE,
  ForbiddenError,
  ReferentialIntegrityError,
  ValidationError,
  type BatchCommitResult,
  type CommitBatchOperation,
  type CommitResult,
  type DeleteResult,
  type DocumentResult,
  type ListPathsResult,
  type ProviderHealth,
  type RepositoryHead,
  type StorageProvider,
  type StoredDocument,
  type WritePrecondition,
} from '../src/index.js';
import {
  applyFieldProjection,
  buildDeleteBatchMutations,
  discoverDeletePlan,
  extractDocumentRefs,
  loadReverseReferencesForParent,
  normalizePopulateInput,
  populateDocumentBatch,
  sourceKeyShortHash,
  stageReverseReferenceMutations,
  type DeletePlannerContext,
} from '../src/relations/index.js';
import { validateBatchOperations } from '../src/storage/batch.js';

function sha(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

class InMemoryRelProvider implements StorageProvider {
  public readonly files = new Map<string, { revision: string; text: string }>();
  private seq = 1;

  public getDocument(path: string): Promise<StoredDocument | null> {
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
      commitSha: sha(`c-${this.seq}`),
      treeSha: sha(`t-${this.seq}`),
    });
  }

  public deleteDocument(path: string): Promise<DeleteResult> {
    this.seq += 1;
    this.files.delete(path);
    return Promise.resolve({
      commitSha: sha(`c-${this.seq}`),
      treeSha: sha(`t-${this.seq}`),
    });
  }

  public listPaths(prefix: string): Promise<ListPathsResult> {
    const paths = [...this.files.keys()].filter((p) => p.startsWith(prefix)).sort();
    return Promise.resolve({ paths });
  }

  public applyBatch(operations: readonly CommitBatchOperation[]): Promise<BatchCommitResult> {
    const normalized = validateBatchOperations(operations);
    const revisions: Record<string, string> = {};
    const deletedPaths: string[] = [];
    this.seq += 1;
    for (const op of normalized) {
      if (op.kind === 'delete') {
        this.files.delete(op.path);
        deletedPaths.push(op.path);
      } else {
        const text = op.serializedContent ?? '';
        const rev = sha(`${this.seq}:${op.path}:${text}`);
        this.files.set(op.path, { revision: rev, text });
        revisions[op.path] = rev;
      }
    }
    return Promise.resolve({
      commitSha: sha(`bc-${this.seq}`),
      treeSha: sha(`bt-${this.seq}`),
      revisions,
      deletedPaths,
    });
  }

  public getRepositoryHead(): Promise<RepositoryHead> {
    return Promise.resolve({
      commitSha: sha(`head-${this.seq}`),
      treeSha: sha(`tree-${this.seq}`),
    });
  }

  public health(): Promise<ProviderHealth> {
    return Promise.resolve({ ok: true });
  }

  public putJsonSync(path: string, doc: Record<string, unknown>): string {
    const text = JSON.stringify(doc, null, 2) + '\n';
    const rev = sha(`${++this.seq}:${text}`);
    this.files.set(path, { revision: rev, text });
    return rev;
  }
}

describe('Reverse-Reference Sharding & Delete Planner (US-027)', () => {
  it('shards reverse references across overflow pages and promotes pages back inline on removals without duplicate paths', async () => {
    const provider = new InMemoryRelProvider();
    const parentId = generateObjectId();
    const childIds = Array.from({ length: 7 }, () => generateObjectId()).sort();
    const revPath = reverseRelationPath('default', 'users', parentId);
    const prefix = sha256Hex(parentId).slice(0, 2);
    expect(revPath).toBe(`.gitdb/databases/default/relations/users/${prefix}/${parentId}.json`);

    const sourceKey = 'default.posts.authorId';
    const ops1 = await stageReverseReferenceMutations(
      provider,
      childIds.map((cid) => ({
        targetDatabase: 'default',
        targetCollection: 'users',
        parentId,
        sourceKey,
        addChildId: cid,
      })),
      { pageSize: 3 }
    );
    await provider.applyBatch(ops1);

    const overflow1 = reverseRelationOverflowPath(
      'default',
      'users',
      parentId,
      sourceKeyShortHash(sourceKey),
      1
    );
    const overflow2 = reverseRelationOverflowPath(
      'default',
      'users',
      parentId,
      sourceKeyShortHash(sourceKey),
      2
    );
    expect(provider.files.has(revPath)).toBe(true);
    expect(provider.files.has(overflow1)).toBe(true);
    expect(provider.files.has(overflow2)).toBe(true);

    const loadedAll = await loadReverseReferencesForParent(provider, {
      database: 'default',
      collection: 'users',
      parentId,
    });
    expect(loadedAll.bySourceKey.get(sourceKey)).toEqual(childIds);

    // Removing first 3 inline children promotes overflow page 1 inline cleanly
    const ops2 = await stageReverseReferenceMutations(
      provider,
      childIds.slice(0, 3).map((cid) => ({
        targetDatabase: 'default',
        targetCollection: 'users',
        parentId,
        sourceKey,
        removeChildId: cid,
      })),
      { pageSize: 3 }
    );
    await provider.applyBatch(ops2);
    expect(provider.files.has(overflow1)).toBe(false);
    expect(provider.files.has(overflow2)).toBe(true);

    const loadedMid = await loadReverseReferencesForParent(provider, {
      database: 'default',
      collection: 'users',
      parentId,
    });
    expect(loadedMid.bySourceKey.get(sourceKey)).toEqual(childIds.slice(3));

    // Removing remaining children deletes primary & remaining overflow files completely
    const ops3 = await stageReverseReferenceMutations(
      provider,
      childIds.slice(3).map((cid) => ({
        targetDatabase: 'default',
        targetCollection: 'users',
        parentId,
        sourceKey,
        removeChildId: cid,
      })),
      { pageSize: 3 }
    );
    await provider.applyBatch(ops3);
    expect(provider.files.has(revPath)).toBe(false);
    expect(provider.files.has(overflow2)).toBe(false);
  });

  it('extracts deduplicated references including array and cross-db relations', () => {
    const schema = new Schema({
      authorId: { type: String, ref: 'users' },
      tagIds: [{ type: String, ref: { collection: 'tags', database: 'shared' } }],
    });
    const authorId = generateObjectId();
    const tag1 = generateObjectId();
    const tag2 = generateObjectId();

    const refs = extractDocumentRefs('app', 'articles', schema, {
      authorId,
      tagIds: [tag1, tag1, tag2],
    });
    expect(refs).toHaveLength(3);
    expect(refs.map((r) => `${r.targetDatabase}:${r.targetCollection}:${r.parentId}`)).toEqual([
      `app:users:${authorId}`,
      `shared:tags:${tag1}`,
      `shared:tags:${tag2}`,
    ]);
  });

  it('enforces restrict, setNull, cascade, maxCascadeDepth, and maxCascadeDocs in DeletePlanner', async () => {
    const provider = new InMemoryRelProvider();
    const schemas = new Map<string, Schema>([
      ['default:orgs', new Schema({ name: String })],
      [
        'default:users',
        new Schema({
          name: String,
          orgId: { type: String, required: true, ref: 'orgs', onDelete: 'cascade' },
        }),
      ],
      [
        'default:posts',
        new Schema({
          title: String,
          authorId: { type: String, required: true, ref: 'users', onDelete: 'cascade' },
          reviewerId: { type: String, nullable: true, ref: 'users', onDelete: 'setNull' },
        }),
      ],
      [
        'default:audit_notes',
        new Schema({
          note: String,
          postId: { type: String, required: true, ref: 'posts', onDelete: 'restrict' },
        }),
      ],
    ]);

    const derivePath = (db: string, col: string, id: string): string => `${db}/${col}/${id}.json`;
    const makeCtx = (maxDocs = 50, maxDepth = 3): DeletePlannerContext => ({
      provider,
      getSchema: (col, db) => schemas.get(`${db}:${col}`),
      derivePath,
      limits: {
        maxCascadeDocs: maxDocs,
        maxCascadeDepth: maxDepth,
        maxDocumentBytes: 100_000,
        maxNestingDepth: 10,
      },
      secondaryBucketPageSize: DEFAULT_SECONDARY_BUCKET_PAGE_SIZE,
      reverseRefPageSize: 500,
    });

    const orgId = generateObjectId();
    const aliceId = generateObjectId();
    const bobId = generateObjectId();
    const postId = generateObjectId();
    const auditId = generateObjectId();

    provider.putJsonSync(derivePath('default', 'orgs', orgId), { _id: orgId, name: 'Acme' });
    provider.putJsonSync(derivePath('default', 'users', aliceId), {
      _id: aliceId,
      name: 'Alice',
      orgId,
    });
    provider.putJsonSync(derivePath('default', 'users', bobId), {
      _id: bobId,
      name: 'Bob',
      orgId,
    });
    provider.putJsonSync(derivePath('default', 'posts', postId), {
      _id: postId,
      title: 'Post 1',
      authorId: aliceId,
      reviewerId: bobId,
    });
    provider.putJsonSync(derivePath('default', 'audit_notes', auditId), {
      _id: auditId,
      note: 'Locked',
      postId,
    });

    const stageOps = await stageReverseReferenceMutations(provider, [
      {
        targetDatabase: 'default',
        targetCollection: 'orgs',
        parentId: orgId,
        sourceKey: 'default.users.orgId',
        addChildId: aliceId,
      },
      {
        targetDatabase: 'default',
        targetCollection: 'orgs',
        parentId: orgId,
        sourceKey: 'default.users.orgId',
        addChildId: bobId,
      },
      {
        targetDatabase: 'default',
        targetCollection: 'users',
        parentId: aliceId,
        sourceKey: 'default.posts.authorId',
        addChildId: postId,
      },
      {
        targetDatabase: 'default',
        targetCollection: 'users',
        parentId: bobId,
        sourceKey: 'default.posts.reviewerId',
        addChildId: postId,
      },
      {
        targetDatabase: 'default',
        targetCollection: 'posts',
        parentId: postId,
        sourceKey: 'default.audit_notes.postId',
        addChildId: auditId,
      },
    ]);
    await provider.applyBatch(stageOps);

    // 1. Restrict blocks deleting post or org (because cascading org -> user -> post hits restrict on audit_notes)
    await expect(
      discoverDeletePlan(makeCtx(), { database: 'default', collection: 'posts', id: postId })
    ).rejects.toBeInstanceOf(ReferentialIntegrityError);

    // 2. Depth cap blocks org -> users -> posts (depth 2) if maxDepth = 1
    await expect(
      discoverDeletePlan(makeCtx(50, 1), { database: 'default', collection: 'orgs', id: orgId })
    ).rejects.toBeInstanceOf(CascadeLimitError);

    // 3. Remove audit note, verify maxCascadeDocs cap works then allow full cascade
    await provider.deleteDocument(derivePath('default', 'audit_notes', auditId));
    await expect(
      discoverDeletePlan(makeCtx(2, 5), { database: 'default', collection: 'orgs', id: orgId })
    ).rejects.toBeInstanceOf(CascadeLimitError);

    const plan = await discoverDeletePlan(makeCtx(10, 5), {
      database: 'default',
      collection: 'orgs',
      id: orgId,
    });
    expect(plan.toDeleteNodes.size).toBe(4);
    const built = await buildDeleteBatchMutations(makeCtx(10, 5), plan, {});
    expect(built.stale).toBe(false);
    if (!built.stale) {
      await provider.applyBatch(built.mutations.map((m) => m.operation));
    }
    expect(provider.files.size).toBe(0);
  });

  it('deduplicates populate targets, applies select projections, and enforces single-hop, RBAC, and maxPopulateIds', async () => {
    const postSchema = new Schema({
      title: String,
      ownerId: { type: String, required: true, ref: 'users' },
      tagIds: [{ type: String, ref: 'tags' }],
    });

    const userId = generateObjectId();
    const tag1 = generateObjectId();
    const tag2 = generateObjectId();

    const userRecord: DocumentResult = {
      document: {
        _id: userId,
        name: 'Ada',
        email: 'ada@example.com',
        passwordHash: 'scrypt$secret',
      },
      revision: 'rev-u1',
      path: 'collections/users/00/u1.json',
    };
    const tagDocs = new Map<string, DocumentResult>([
      [
        `default:tags:${tag1}`,
        {
          document: { _id: tag1, label: 'ts', internalNote: 'hidden' },
          revision: 'rev-t1',
          path: 'collections/tags/00/t1.json',
        },
      ],
      [
        `default:tags:${tag2}`,
        {
          document: { _id: tag2, label: 'git', internalNote: 'hidden' },
          revision: 'rev-t2',
          path: 'collections/tags/00/t2.json',
        },
      ],
    ]);

    const tenPosts: DocumentResult[] = Array.from({ length: 10 }, (_, idx) => ({
      document: {
        _id: generateObjectId(),
        title: `Post ${idx}`,
        ownerId: userId,
        tagIds: idx === 0 ? [tag1, tag2] : [],
      },
      revision: `rev-p-${idx}`,
      path: `collections/posts/00/p-${idx}.json`,
    }));

    let fetchCalls = 0;
    const hydrated = await populateDocumentBatch({
      database: 'default',
      collection: 'posts',
      schema: postSchema,
      records: tenPosts,
      populate: [
        { path: 'ownerId', select: ['name', 'email'] },
        { path: 'tagIds', select: ['-internalNote'] },
      ],
      maxPopulateIds: 5,
      fetchTargetDocument: ({ database, collection, id }) => {
        fetchCalls += 1;
        if (collection === 'users' && id === userId) return Promise.resolve(userRecord);
        return Promise.resolve(tagDocs.get(`${database}:${collection}:${id}`) ?? null);
      },
    });

    // 10 posts sharing 1 ownerId + 2 tags -> 3 deduplicated reads (NOT 12)
    expect(fetchCalls).toBe(3);
    expect(hydrated[0]!.document['ownerId']).toEqual({
      _id: userId,
      name: 'Ada',
      email: 'ada@example.com',
    });
    expect(hydrated[0]!.document['tagIds']).toEqual([
      { _id: tag1, label: 'ts' },
      { _id: tag2, label: 'git' },
    ]);
    // Never mutates cached source records in place
    expect(tenPosts[0]!.document['ownerId']).toBe(userId);

    // Reject 2-hop populate path or undeclared field
    expect(() => normalizePopulateInput('ownerId.orgId', postSchema)).toThrow(ValidationError);
    expect(() => normalizePopulateInput('title', postSchema)).toThrow(ValidationError);

    // Reject mixing inclusion/exclusion except -_id
    expect(() => applyFieldProjection({ _id: '1', a: 1, b: 2 }, ['a', '-b'])).toThrow(
      ValidationError
    );
    expect(applyFieldProjection({ _id: '1', a: 1, b: 2 }, ['a', '-_id'])).toEqual({ a: 1 });

    // Reject exceeding maxPopulateIds (3 unique IDs when cap = 2)
    await expect(
      populateDocumentBatch({
        database: 'default',
        collection: 'posts',
        schema: postSchema,
        records: tenPosts,
        populate: ['ownerId', 'tagIds'],
        maxPopulateIds: 2,
        fetchTargetDocument: () => Promise.resolve(null),
      })
    ).rejects.toBeInstanceOf(ValidationError);

    // Enforce target RBAC authorization even when matching record array is empty
    await expect(
      populateDocumentBatch({
        database: 'default',
        collection: 'posts',
        schema: postSchema,
        records: [],
        populate: 'ownerId',
        maxPopulateIds: 10,
        authorizeTarget: ({ collection }) => {
          if (collection === 'users') {
            throw new ForbiddenError('Missing documents:read on users.');
          }
        },
        fetchTargetDocument: () => Promise.resolve(null),
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
