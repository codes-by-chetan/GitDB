import { createHash } from 'node:crypto';
import { DEFAULT_DATABASE_NAME, generateObjectId, Schema } from '@gitdb/schema';
import { describe, expect, it } from 'vitest';
import {
  applyMongoUpdate,
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  GitDBEngine,
  InvalidReferenceError,
  KeyedAsyncLockManager,
  matchesParsedFilter,
  parseMongoFilter,
  parseMongoUpdate,
  QueryScanLimitError,
  ReferentialIntegrityError,
  RepoCommitCoordinator,
  SchemaRegistry,
  UniqueConstraintError,
  ValidationError,
  type BatchCommitResult,
  type CommitBatchOperation,
  type CommitResult,
  type DeleteResult,
  type ListPathsResult,
  type ProviderHealth,
  type RepositoryHead,
  type StorageProvider,
  type StoredDocument,
  type WritePrecondition,
} from '../src/index.js';
import { validateBatchOperations } from '../src/storage/batch.js';

function sha(val: string): string {
  return createHash('sha1').update(val).digest('hex');
}

class InMemoryQueryProvider implements StorageProvider {
  public readonly files = new Map<string, { revision: string; text: string }>();
  public listPathsCalls = 0;
  public getDocCalls = 0;
  private seq = 1;

  public resetCounters(): void {
    this.listPathsCalls = 0;
    this.getDocCalls = 0;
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
      commitSha: sha(`c-${this.seq}`),
      treeSha: sha(`t-${this.seq}`),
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
      commitSha: sha(`c-${this.seq}`),
      treeSha: sha(`t-${this.seq}`),
    });
  }

  public listPaths(prefix: string, cursor?: string, limit = 100): Promise<ListPathsResult> {
    this.listPathsCalls += 1;
    const clean = prefix.endsWith('/') ? prefix : `${prefix}/`;
    const all = [...this.files.keys()].filter((p) => p.startsWith(clean)).sort();
    const start = cursor ? Number(cursor) : 0;
    const slice = all.slice(start, start + limit);
    const nextOffset = start + slice.length;
    return Promise.resolve({
      paths: slice,
      ...(nextOffset < all.length ? { nextCursor: String(nextOffset) } : {}),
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
        const existing = this.files.get(op.path);
        if (op.preconditionKind === 'absent' && existing) {
          return Promise.reject(new Error(`Already exists in batch: ${op.path}`));
        }
        if (op.preconditionKind === 'revision' && existing?.revision !== op.expectedRevision) {
          return Promise.reject(new Error(`Revision mismatch in batch: ${op.path}`));
        }
        const rev = sha(`${this.seq}:${op.path}:${text}`);
        this.files.set(op.path, { revision: rev, text });
        revisions[op.path] = rev;
      } else {
        this.files.delete(op.path);
        deletedPaths.push(op.path);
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
    return Promise.resolve({ commitSha: sha(`h-${this.seq}`), treeSha: sha(`t-${this.seq}`) });
  }

  public health(): Promise<ProviderHealth> {
    return Promise.resolve({ ok: true });
  }
}

describe('Bounded Mongo Query Planner & Update Operators (US-029)', () => {
  it('evaluates Mongo filter AST operators, dot-paths, array matching, and rejects unsafe operators/regexes', () => {
    const doc = {
      _id: '6b1265ffeff47a25b713ad22',
      title: 'GitDB Engine',
      score: 42,
      tags: ['typescript', 'db'],
      meta: { env: 'prod', nested: null },
      items: [
        { sku: 'A1', qty: 2 },
        { sku: 'B2', qty: 5 },
      ],
      deletedAt: undefined,
    };

    expect(
      matchesParsedFilter(
        doc,
        parseMongoFilter({
          title: { $regex: '^gitdb', $options: 'i' },
          score: { $gte: 40, $lt: 50, $ne: 41 },
          tags: 'db',
          'meta.env': { $in: ['prod', 'staging'] },
          'meta.nested': null,
          'items.sku': 'B2',
        })
      )
    ).toBe(true);

    expect(matchesParsedFilter(doc, parseMongoFilter({ tags: { $size: 2 } }))).toBe(true);
    expect(matchesParsedFilter(doc, parseMongoFilter({ tags: { $size: 3 } }))).toBe(false);
    expect(matchesParsedFilter(doc, parseMongoFilter({ 'meta.env': { $exists: true } }))).toBe(
      true
    );
    expect(matchesParsedFilter(doc, parseMongoFilter({ 'meta.missing': { $exists: false } }))).toBe(
      true
    );

    expect(
      matchesParsedFilter(
        doc,
        parseMongoFilter({
          $or: [
            { score: 99 },
            { $and: [{ tags: 'typescript' }, { 'meta.env': { $nin: ['dev'] } }] },
          ],
        })
      )
    ).toBe(true);
    expect(
      matchesParsedFilter(
        doc,
        parseMongoFilter({
          $nor: [{ score: 99 }, { tags: 'python' }],
        })
      )
    ).toBe(true);

    // Unsafe operators, ReDoS regexes, and prototype pollution rejected upfront
    expect(() => parseMongoFilter({ $where: '1 === 1' })).toThrow(ValidationError);
    expect(() => parseMongoFilter({ title: { $regex: '^(a+)+$' } })).toThrow(ValidationError);
    expect(() => parseMongoFilter({ title: { $regex: '(a|aa)+' } })).toThrow(ValidationError);
    expect(() => parseMongoFilter({ title: { $regex: '.*.*x' } })).toThrow(ValidationError);
    expect(() => parseMongoFilter({ ['__proto__']: { admin: true } })).toThrow(ValidationError);
  });

  it('uses unique/secondary/ref indexes with 0 listPaths() scans, sorts/paginates, and throws QUERY_SCAN_LIMIT_EXCEEDED on large unindexed scans', async () => {
    const provider = new InMemoryQueryProvider();
    const settings = createDefaultRepoSettings();
    settings.limits.maxScanDocs = 5;
    settings.limits.maxApiCallsPerQuery = 10;

    const schemas = new SchemaRegistry();
    schemas.set('users', new Schema({ email: { type: String, required: true, unique: true } }));
    schemas.set(
      'tasks',
      new Schema({
        code: { type: String, required: true, unique: true },
        status: { type: String, required: true, index: true },
        ownerId: { type: String, required: true, ref: 'users', onDelete: 'restrict' },
        priority: { type: Number, required: true },
        notes: { type: String, default: '' },
      })
    );

    const engine = new GitDBEngine({
      provider,
      repoConfig: createDefaultRepoConfig(),
      settings,
      schemas,
      locks: new KeyedAsyncLockManager(2_000),
      coordinator: new RepoCommitCoordinator(),
    });

    const user = await engine.createDocument('users', { email: 'lead@gitdb.dev' });
    const ownerId = String(user.document['_id']);

    await engine.insertManyDocuments('tasks', [
      { code: 'T1', status: 'open', ownerId, priority: 3, notes: 'gamma' },
      { code: 'T2', status: 'open', ownerId, priority: 1, notes: 'alpha' },
      { code: 'T3', status: 'closed', ownerId, priority: 2, notes: 'beta' },
      { code: 'T4', status: 'open', ownerId, priority: 5, notes: 'epsilon' },
      { code: 'T5', status: 'open', ownerId, priority: 4, notes: 'delta' },
      { code: 'T6', status: 'closed', ownerId, priority: 6, notes: 'zeta' },
    ]);

    // 1. Unique index acceleration + projection + 0 listPaths
    provider.resetCounters();
    const uniqHit = await engine.findDocuments('tasks', {
      database: DEFAULT_DATABASE_NAME,
      filter: { code: 'T2' },
      projection: ['code', 'priority', '-_id'],
    });
    expect(uniqHit.indexed).toBe(true);
    expect(uniqHit.strategy).toBe('unique');
    expect(provider.listPathsCalls).toBe(0);
    expect(uniqHit.items.map((x) => x.document)).toEqual([{ code: 'T2', priority: 1 }]);

    // 2. Reverse-ref / Secondary acceleration + post-filter + sort + skip + limit
    provider.resetCounters();
    const sortedOpen = await engine.findDocuments('tasks', {
      filter: { ownerId, priority: { $gte: 2 } },
      sort: { priority: -1 },
      skip: 1,
      limit: 2,
      projection: ['code', 'priority'],
    });
    expect(sortedOpen.indexed).toBe(true);
    expect(provider.listPathsCalls).toBe(0);
    expect(sortedOpen.items.map((x) => x.document['code'])).toEqual(['T5', 'T1']);

    // 3. Early stop unindexed query succeeds when limit satisfied within maxScanDocs = 5
    const fastUnindexed = await engine.findDocuments('tasks', {
      filter: { notes: { $ne: 'missing' } },
      limit: 2,
    });
    expect(fastUnindexed.items).toHaveLength(2);
    expect(fastUnindexed.indexed).toBe(false);

    // 4. Exhausting unindexed scan over 6 docs with maxScanDocs = 5 throws QUERY_SCAN_LIMIT_EXCEEDED
    await expect(
      engine.countDocuments('tasks', {
        filter: { notes: 'zeta' },
      })
    ).rejects.toBeInstanceOf(QueryScanLimitError);
  });

  it('applies Mongo update operators cleanly, enforces immutability/required/unique/ref, and rolls back batch conflicts atomically', async () => {
    const provider = new InMemoryQueryProvider();
    const settings = createDefaultRepoSettings();
    const schemas = new SchemaRegistry();
    schemas.set('orgs', new Schema({ name: { type: String, required: true } }));
    schemas.set(
      'accounts',
      new Schema({
        handle: { type: String, required: true, unique: true, caseInsensitive: true },
        slug: { type: String, required: true, immutable: true },
        orgId: { type: String, required: true, ref: 'orgs', onDelete: 'restrict' },
        score: { type: Number, default: 10 },
        tags: { type: 'array', items: String, default: [] },
        bio: String,
        touchedAt: String,
      })
    );

    const engine = new GitDBEngine({
      provider,
      repoConfig: createDefaultRepoConfig(),
      settings,
      schemas,
      locks: new KeyedAsyncLockManager(2_000),
      coordinator: new RepoCommitCoordinator(),
    });

    const org = await engine.createDocument('orgs', { name: 'Acme' });
    const orgId = String(org.document['_id']);

    await engine.insertManyDocuments('accounts', [
      { handle: 'alice', slug: 's-alice', orgId, score: 10, tags: ['core'], bio: 'v1' },
      { handle: 'bob', slug: 's-bob', orgId, score: 20, tags: ['db'] },
    ]);

    // Pure update helper validations
    const parsedOp = parseMongoUpdate({
      $inc: { score: 5 },
      $push: { tags: { $each: ['ts', 'git'] } },
      $min: { score2: 5 },
      $currentDate: { touchedAt: true },
      $unset: { bio: '' },
    });
    const nextCandidate = applyMongoUpdate(
      {
        _id: generateObjectId(),
        handle: 'a',
        slug: 's',
        orgId,
        score: 10,
        tags: ['core'],
        bio: 'old',
      },
      parsedOp
    );
    expect(nextCandidate['score']).toBe(15);
    expect(nextCandidate['tags']).toEqual(['core', 'ts', 'git']);
    expect(nextCandidate['bio']).toBeUndefined();
    expect(typeof nextCandidate['touchedAt']).toBe('string');

    expect(() => parseMongoUpdate({ $set: { a: 1 }, $unset: { 'a.b': 1 } })).toThrow(
      ValidationError
    );
    expect(() => parseMongoUpdate({ $set: { a: 1 }, plainField: 2 })).toThrow(ValidationError);
    expect(() => parseMongoUpdate({ $set: { _id: '123' } })).toThrow(ValidationError);

    // Reject mutating immutable field, unsetting required field, or setting dangling ref
    await expect(
      engine.updateOneByFilter('accounts', { handle: 'alice' }, { $set: { slug: 'hacked' } })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      engine.updateOneByFilter('accounts', { handle: 'alice' }, { $unset: { handle: '' } })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      engine.updateOneByFilter(
        'accounts',
        { handle: 'alice' },
        { $set: { orgId: 'dddddddddddddddddddddddd' } }
      )
    ).rejects.toBeInstanceOf(InvalidReferenceError);

    // Valid updateOne with $inc + $addToSet + upsert
    const updAlice = await engine.updateOneByFilter(
      'accounts',
      { handle: 'alice' },
      {
        $inc: { score: 7 },
        $addToSet: { tags: { $each: ['core', 'node'] } },
        $unset: { bio: '' },
      }
    );
    expect(updAlice.modifiedCount).toBe(1);
    expect(updAlice.document?.document['score']).toBe(17);
    expect(updAlice.document?.document['tags']).toEqual(['core', 'node']);
    expect(updAlice.document?.document['bio']).toBeUndefined();

    // updateMany atomic rollback when unique collision would occur across batch!
    await expect(
      engine.updateManyByFilter('accounts', {}, { $set: { handle: 'colliding-handle' } })
    ).rejects.toBeInstanceOf(UniqueConstraintError);

    // Verify Alice & Bob kept their original handles & scores after rollback
    expect((await engine.findByUniqueKey('accounts', { handle: 'alice' }))?.document['score']).toBe(
      17
    );
    expect((await engine.findByUniqueKey('accounts', { handle: 'bob' }))?.document['score']).toBe(
      20
    );

    // Valid updateMany increments both atomically, upsert inserts Carol, and restrict blocks org delete!
    const bulkUpd = await engine.updateManyByFilter('accounts', {}, { $inc: { score: 1 } });
    expect(bulkUpd.modifiedCount).toBe(2);

    const upserted = await engine.updateOneByFilter(
      'accounts',
      { handle: 'carol' },
      { $setOnInsert: { slug: 's-carol', orgId }, $set: { score: 99 } },
      { upsert: true }
    );
    expect(upserted.upsertedCount).toBe(1);

    await expect(engine.deleteManyByFilter('orgs', { _id: orgId })).rejects.toBeInstanceOf(
      ReferentialIntegrityError
    );

    // Clear accounts cleanly with deleteMany, then org delete succeeds
    const cleared = await engine.deleteManyByFilter('accounts', {});
    expect(cleared.deletedCount).toBe(3);
    const delOrg = await engine.deleteOneByFilter('orgs', { _id: orgId });
    expect(delOrg.deletedCount).toBe(1);
  });
});
