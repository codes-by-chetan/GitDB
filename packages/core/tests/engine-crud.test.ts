import { describe, expect, it } from 'vitest';
import { Schema } from '@gitdb/schema';
import {
  ConflictError,
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  GitDBEngine,
  KeyedAsyncLockManager,
  PreconditionFailedError,
  RepoCommitCoordinator,
  SchemaRegistry,
  ValidationError,
  type CommitResult,
  type DeleteResult,
  type ListPathsResult,
  type RepositoryHead,
  type StorageProvider,
  type StoredDocument,
  type WritePrecondition,
} from '../src/index.js';

class InMemoryTestProvider implements StorageProvider {
  public readonly docs = new Map<string, { value: Record<string, unknown>; revision: string }>();
  public seq = 0;
  public forceConflictOnNextPut = false;

  public async getDocument(path: string): Promise<StoredDocument | null> {
    await Promise.resolve();
    const entry = this.docs.get(path);
    if (!entry) return null;
    const id = path.split('/').pop()!.replace('.json', '');
    return {
      id,
      path,
      revision: entry.revision,
      value: structuredClone(entry.value),
    };
  }

  public async putDocument(
    path: string,
    value: Record<string, unknown>,
    precondition: WritePrecondition
  ): Promise<CommitResult> {
    await Promise.resolve();
    if (this.forceConflictOnNextPut) {
      this.forceConflictOnNextPut = false;
      throw new ConflictError('Simulated external concurrent commit.');
    }
    const existing = this.docs.get(path);
    if (precondition.kind === 'absent' && existing) {
      throw new ConflictError('Already exists.');
    }
    if (precondition.kind === 'revision' && existing?.revision !== precondition.revision) {
      throw new ConflictError('Stale SHA.');
    }
    this.seq++;
    const rev = `rev_${this.seq}`;
    this.docs.set(path, { value: structuredClone(value), revision: rev });
    return { revision: rev, commitSha: `commit_${this.seq}`, treeSha: `tree_${this.seq}` };
  }

  public async deleteDocument(path: string, expectedRevision: string): Promise<DeleteResult> {
    await Promise.resolve();
    const existing = this.docs.get(path);
    if (!existing || existing.revision !== expectedRevision) {
      throw new ConflictError('Stale delete SHA.');
    }
    this.docs.delete(path);
    this.seq++;
    return { commitSha: `commit_${this.seq}`, treeSha: `tree_${this.seq}` };
  }

  public async listPaths(prefix: string, _cursor?: string, limit = 20): Promise<ListPathsResult> {
    await Promise.resolve();
    const paths = Array.from(this.docs.keys())
      .filter((p) => p.startsWith(`${prefix}/`))
      .sort()
      .slice(0, limit);
    return { paths };
  }

  public async getRepositoryHead(): Promise<RepositoryHead> {
    await Promise.resolve();
    return { commitSha: `commit_${this.seq}`, treeSha: `tree_${this.seq}` };
  }

  public async health(): Promise<{ ok: boolean }> {
    await Promise.resolve();
    return { ok: true };
  }
}

describe('GitDBEngine CRUD, preconditions, and reconciliation', () => {
  function setupEngine(): { engine: GitDBEngine; provider: InMemoryTestProvider } {
    const provider = new InMemoryTestProvider();
    const schemas = new SchemaRegistry();
    schemas.set(
      'users',
      new Schema({
        name: { type: String, required: true },
        age: { type: Number, min: 0 },
      })
    );
    const engine = new GitDBEngine({
      provider,
      repoConfig: createDefaultRepoConfig(),
      settings: createDefaultRepoSettings(),
      schemas,
      locks: new KeyedAsyncLockManager(),
      coordinator: new RepoCommitCoordinator(),
    });
    return { engine, provider };
  }

  it('executes create, read, patch, replace, list, and delete with strict If-Match enforcement', async () => {
    const { engine } = setupEngine();

    const created = await engine.createDocument('users', { name: 'Ada', age: 35 });
    const id = String(created.document['_id']);
    expect(id).toMatch(/^[0-9a-f]{24}$/);

    const fetched = await engine.getDocument('users', id);
    expect(fetched?.revision).toBe(created.revision);
    expect(fetched?.document['name']).toBe('Ada');

    // Missing If-Match fails with 412 by default
    await expect(engine.patchDocument('users', id, { age: 36 })).rejects.toBeInstanceOf(
      PreconditionFailedError
    );

    // Stale revision fails with 412
    await expect(
      engine.patchDocument('users', id, { age: 36 }, { expectedRevision: 'rev_wrong' })
    ).rejects.toBeInstanceOf(PreconditionFailedError);

    // Valid PATCH preserves _id and createdAt while advancing revision & updatedAt
    const patched = await engine.patchDocument(
      'users',
      id,
      { age: 36 },
      { expectedRevision: created.revision }
    );
    expect(patched.document['_id']).toBe(id);
    expect(patched.document['createdAt']).toBe(created.document['createdAt']);
    expect(patched.document['age']).toBe(36);
    expect(patched.revision).not.toBe(created.revision);

    // Invalid schema field on PATCH fails 422
    await expect(
      engine.patchDocument('users', id, { age: -1 }, { expectedRevision: patched.revision })
    ).rejects.toBeInstanceOf(ValidationError);

    // Bounded list returns lightweight items
    const listed = await engine.listDocuments('users', { limit: 10 });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?._id).toBe(id);

    // Delete with stale revision fails 412; valid delete succeeds
    await expect(
      engine.deleteDocument('users', id, { expectedRevision: created.revision })
    ).rejects.toBeInstanceOf(PreconditionFailedError);

    await engine.deleteDocument('users', id, { expectedRevision: patched.revision });
    expect(await engine.getDocument('users', id)).toBeNull();
  });

  it('coalesces duplicate Idempotency-Key creates and surfaces external conflicts cleanly', async () => {
    const { engine, provider } = setupEngine();

    const [a, b] = await Promise.all([
      engine.createDocument('users', { name: 'Grace' }, { idempotencyKey: 'req-123' }),
      engine.createDocument('users', { name: 'Grace' }, { idempotencyKey: 'req-123' }),
    ]);

    expect(a.document['_id']).toBe(b.document['_id']);
    expect(provider.docs.size).toBe(1);

    provider.forceConflictOnNextPut = true;
    await expect(
      engine.patchDocument(
        'users',
        String(a.document['_id']),
        { name: 'Grace H.' },
        { expectedRevision: a.revision }
      )
    ).rejects.toBeInstanceOf(ConflictError);

    const reconciled = await engine.reconcileDocument('users', String(a.document['_id']));
    expect(reconciled?.revision).toBe(a.revision);
  });
});
