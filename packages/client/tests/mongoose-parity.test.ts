import { describe, expect, it, vi } from 'vitest';
import {
  GitDB,
  GitDBPreconditionError,
  GitDBValidationError,
  Model,
  Schema,
  normalizeQuerySort,
} from '../src/index.js';

describe('@gitdb/client Mongoose Parity — QueryBuilder, DocumentInstance & Hooks (US-030)', () => {
  it('normalizes Mongoose string and object sort specs and validates QueryBuilder chains', () => {
    expect(normalizeQuerySort('-createdAt title +priority')).toEqual({
      createdAt: -1,
      title: 1,
      priority: 1,
    });
    expect(normalizeQuerySort({ age: 'desc', name: 'asc' })).toEqual({
      age: -1,
      name: 1,
    });
    expect(() => normalizeQuerySort('')).toThrow(GitDBValidationError);
  });

  it('chains QueryBuilder .select/.sort/.limit/.skip/.cursor/.populate/.bypassCache cleanly on find, findPage, findOne, exists & countDocuments', async () => {
    const requests: Array<{ url: string; method: string; body: Record<string, unknown> | null }> =
      [];
    const sampleDoc = {
      document: {
        _id: '507f1f77bcf86cd799439011',
        title: 'Design Notes',
        priority: 3,
        ownerId: { _id: '507f1f77bcf86cd799439099', name: 'Ada' },
      },
      revision: 'rev-1',
      path: 'collections/notes/ab/507f1f77bcf86cd799439011.json',
    };

    const mockFetch: typeof fetch = (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      const body =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      requests.push({ url, method, body });

      if (url.endsWith('/find')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              database: 'default',
              collection: 'notes',
              items: [sampleDoc],
              indexed: true,
              strategy: 'secondary',
              indexName: 'idx_priority',
              scanned: 1,
              apiCalls: 2,
              nextCursor: 'next-tok',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        );
      }
      if (url.endsWith('/count')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              database: 'default',
              collection: 'notes',
              count: 7,
              indexed: true,
              strategy: 'secondary',
              indexName: 'idx_priority',
              scanned: 7,
              apiCalls: 1,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    };

    const schema = new Schema({
      title: { type: String, required: true },
      priority: { type: Number, default: 1 },
      ownerId: { type: String, ref: 'users' },
    });
    const db = new GitDB({
      endpoint: 'http://127.0.0.1:3000',
      apiKey: 'gdb_live_test',
      fetchFn: mockFetch,
    });
    const Note = db.model('notes', schema);

    const qb = Note.find({ priority: { $gte: 2 } })
      .select('title priority ownerId')
      .sort('-priority title')
      .limit(5)
      .skip(1)
      .cursor('c-1')
      .populate('ownerId', ['name'])
      .bypassCache();

    const rows = await qb;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.document.title).toBe('Design Notes');
    expect(() => qb.limit(10)).toThrow(GitDBValidationError);

    expect(requests[0]).toEqual({
      url: 'http://127.0.0.1:3000/api/v1/collections/notes/find',
      method: 'POST',
      body: {
        filter: { priority: { $gte: 2 } },
        projection: 'title priority ownerId',
        sort: { priority: -1, title: 1 },
        limit: 5,
        skip: 1,
        cursor: 'c-1',
        populate: [{ path: 'ownerId', select: ['name'] }],
        bypassCache: true,
      },
    });

    const page = await Note.findPage({ priority: 3 }).limit(2).exec();
    expect(page.nextCursor).toBe('next-tok');
    expect(page.strategy).toBe('secondary');

    const one = await Note.findOne({ priority: 3 }).select(['title']);
    expect(one?.document._id).toBe('507f1f77bcf86cd799439011');
    expect(requests[2]?.body?.['limit']).toBe(1);

    const exists = await Note.exists({ title: 'Design Notes' });
    expect(exists).toEqual({ _id: '507f1f77bcf86cd799439011' });

    const count = await Note.countDocuments({ priority: { $gte: 1 } });
    expect(count).toBe(7);

    // findById uses POST /find when .select() is applied
    const projectedById = await Note.findById('507f1f77bcf86cd799439011').select(['title']);
    expect(projectedById?.document.title).toBe('Design Notes');
    expect(requests[5]?.url).toContain('/find');
  });

  it('constructs callable Models (new Model(doc)), tracks dirty fields, runs save/validate hooks, and skips no-op saves', async () => {
    const hookOrder: string[] = [];
    const httpCalls: Array<{ method: string; url: string; ifMatch: string | null }> = [];

    const userSchema = new Schema(
      {
        name: { type: String, required: true, trim: true },
        email: { type: String, required: true, trim: true, lowercase: true },
        bio: { type: String, default: '' },
      },
      { strict: 'throw', timestamps: true }
    );

    userSchema.pre('validate', (ctx) => {
      hookOrder.push(`pre:validate:${ctx.isNew ? 'new' : 'existing'}`);
    });
    userSchema.pre('save', (ctx) => {
      hookOrder.push(`pre:save:${ctx.isNew ? 'new' : 'existing'}`);
      if (ctx.document && ctx.document['name'] === 'Forbidden') {
        throw new Error('Blocked by pre-save hook');
      }
    });
    userSchema.post('save', (ctx) => {
      hookOrder.push(`post:save:${ctx.isNew ? 'new' : 'existing'}`);
    });

    const mockFetch: typeof fetch = (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      httpCalls.push({ method, url, ifMatch: headers.get('if-match') });

      const body =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      const nextRev = method === 'POST' ? 'rev-created-1' : 'rev-updated-2';
      return Promise.resolve(
        new Response(
          JSON.stringify({
            document: {
              _id: '507f1f77bcf86cd799439022',
              name: body['name'] ?? 'Ada',
              email: body['email'] ?? 'ada@example.com',
              bio: body['bio'] ?? '',
              createdAt: '2026-12-08T10:00:00.000Z',
              updatedAt: '2026-12-08T10:05:00.000Z',
            },
            revision: nextRev,
            path: 'collections/users/ab/507f1f77bcf86cd799439022.json',
          }),
          { status: method === 'POST' ? 201 : 200, headers: { 'content-type': 'application/json' } }
        )
      );
    };

    const db = new GitDB({
      endpoint: 'http://127.0.0.1:3000',
      apiKey: 'gdb_live_test',
      fetchFn: mockFetch,
    });
    const User = db.model('users', userSchema);
    expect(User instanceof Model).toBe(true);

    const blockedDoc = new User({ name: 'Forbidden', email: 'BAD@EXAMPLE.COM' });
    await expect(blockedDoc.save()).rejects.toThrow('Blocked by pre-save hook');
    expect(httpCalls).toHaveLength(0);

    hookOrder.length = 0;
    const ada = new User({ name: 'Ada Lovelace', email: 'ADA@EXAMPLE.COM' });
    expect(ada.isNew).toBe(true);
    expect(ada.isModified()).toBe(true);

    // Direct property mutation & unset via Proxy + DocumentInstance methods
    ada.bio = 'First programmer';
    expect(ada.get('bio')).toBe('First programmer');
    await ada.save();

    expect(ada.isNew).toBe(false);
    expect(ada._id).toBe('507f1f77bcf86cd799439022');
    expect(ada.revision).toBe('rev-created-1');
    expect(ada.isModified()).toBe(false);
    expect(hookOrder).toEqual(['pre:validate:new', 'pre:save:new', 'post:save:new']);
    expect(httpCalls[0]?.method).toBe('POST');

    // No-op save performs zero HTTP writes
    await ada.save();
    expect(httpCalls).toHaveLength(1);

    // Mutate existing doc and save -> sends PUT with If-Match
    hookOrder.length = 0;
    ada.set('bio', 'Pioneer of computing');
    expect(ada.isModified('bio')).toBe(true);
    expect(ada.modifiedPaths()).toEqual(['bio']);

    await ada.save();
    expect(ada.revision).toBe('rev-updated-2');
    expect(ada.isModified()).toBe(false);
    expect(hookOrder).toEqual(['pre:validate:existing', 'pre:save:existing', 'post:save:existing']);
    expect(httpCalls[1]).toEqual({
      method: 'PUT',
      url: 'http://127.0.0.1:3000/api/v1/collections/users/documents/507f1f77bcf86cd799439022',
      ifMatch: 'rev-created-1',
    });

    // Requires revision before saving manually hydrated doc without revision
    const broken = User.hydrate({
      document: { _id: '507f1f77bcf86cd799439022', name: 'Ada', email: 'ada@example.com', bio: '' },
      revision: '',
      path: 'p',
    });
    broken.name = 'Ada 2';
    await expect(broken.save()).rejects.toBeInstanceOf(GitDBPreconditionError);
  });

  it('rejects unsafe prototype keys on DocumentInstance set/unset cleanly without mutating prototypes', () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const db = new GitDB({
      endpoint: 'http://127.0.0.1:3000',
      apiKey: 'gdb_live_test',
      fetchFn: fetchSpy,
    });
    const Item = db.model('items', new Schema({ name: String }));
    const item = new Item({ name: 'Widget' });

    expect(() => item.set('__proto__.polluted', 'yes')).toThrow(GitDBValidationError);
    expect(() => item.set('constructor.prototype.polluted', 'yes')).toThrow(GitDBValidationError);
    expect(() => item.set('_id', '507f1f77bcf86cd799439099')).toThrow(GitDBValidationError);
    expect(() => item.unset('__proto__')).toThrow(GitDBValidationError);
    expect((Object.prototype as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
