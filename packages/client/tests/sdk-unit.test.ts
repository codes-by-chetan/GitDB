import { describe, expect, it, vi } from 'vitest';
import {
  GitDB,
  GitDBAuthError,
  GitDBConflictError,
  GitDBNotFoundError,
  GitDBPreconditionError,
  GitDBRateLimitError,
  GitDBTimeoutError,
  GitDBUnavailableError,
  GitDBValidationError,
  Schema,
} from '../src/index.js';

describe('@gitdb/client SDK unit behavior', () => {
  it('preserves user property literally named "revision" without colliding with Git blob ETag', async () => {
    const schema = new Schema({
      title: { type: String, required: true },
      revision: { type: Number, required: true },
    });

    let lastIfMatch: string | null = null;
    const mockFetch: typeof fetch = (_input, init) => {
      const headers = new Headers(init?.headers);
      lastIfMatch = headers.get('if-match');
      expect(headers.get('authorization')).toBe('Bearer gdb_live_abc');

      return Promise.resolve(
        new Response(
          JSON.stringify({
            document: {
              _id: '507f1f77bcf86cd799439011',
              title: 'Spec v2',
              revision: 42,
            },
            revision: 'git_blob_sha_999',
            path: 'collections/docs/ab/507f1f77bcf86cd799439011.json',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
    };

    const db = new GitDB({
      endpoint: 'https://db.example.internal/',
      apiKey: 'gdb_live_abc',
      fetchFn: mockFetch,
    });
    const Doc = db.model('docs', schema);

    const created = await Doc.create({ title: 'Spec v2', revision: 42 });
    expect(created.revision).toBe('git_blob_sha_999');
    expect(created.document.revision).toBe(42);

    await Doc.updateById(
      '507f1f77bcf86cd799439011',
      { revision: 43 },
      { revision: created.revision }
    );
    expect(lastIfMatch).toBe('git_blob_sha_999');
  });

  it('pre-validates payloads locally and enforces revision precondition before HTTP calls', async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const db = new GitDB({
      endpoint: 'http://127.0.0.1:3000',
      apiKey: 'gdb_live_test',
      fetchFn: fetchSpy,
    });

    const User = db.model(
      'users',
      new Schema({
        email: { type: String, required: true, minLength: 5 },
      })
    );

    await expect(User.create({ email: 'a@b' })).rejects.toBeInstanceOf(GitDBValidationError);
    await expect(
      User.updateById('507f1f77bcf86cd799439011', { email: 'valid@example.com' }, { revision: '' })
    ).rejects.toBeInstanceOf(GitDBPreconditionError);
    await expect(User.findById('not-an-objectid')).rejects.toBeInstanceOf(GitDBValidationError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('retries only safe GET requests on 429/503 and never retries POST/PATCH mutations', async () => {
    let getCalls = 0;
    let postCalls = 0;

    const mockFetch: typeof fetch = (_input, init) => {
      if (init?.method === 'GET') {
        getCalls++;
        if (getCalls === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: { code: 'RATE_LIMITED', message: 'Slow down', retryable: true },
              }),
              {
                status: 429,
                headers: { 'content-type': 'application/json', 'retry-after': '0' },
              }
            )
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              document: { _id: '507f1f77bcf86cd799439011', name: 'Ok' },
              revision: 'blob_1',
              path: 'collections/users/00/507f1f77bcf86cd799439011.json',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        );
      }

      postCalls++;
      return Promise.resolve(
        new Response('<html>502 Bad Gateway</html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        })
      );
    };

    const db = new GitDB({
      endpoint: 'http://127.0.0.1:3000',
      apiKey: 'gdb_live_key',
      maxReadRetries: 2,
      baseRetryDelayMs: 10,
      fetchFn: mockFetch,
    });
    const User = db.model('users', new Schema({ name: { type: String, required: true } }));

    const found = await User.findById('507f1f77bcf86cd799439011');
    expect(getCalls).toBe(2);
    expect(found?.revision).toBe('blob_1');

    await expect(User.create({ name: 'NoRetry' })).rejects.toBeInstanceOf(GitDBUnavailableError);
    expect(postCalls).toBe(1);
  });

  it('maps server HTTP status codes, timeouts, and caller AbortSignals accurately', async () => {
    const statusToClass = [
      [401, GitDBAuthError],
      [403, GitDBAuthError],
      [404, GitDBNotFoundError],
      [409, GitDBConflictError],
      [412, GitDBPreconditionError],
      [422, GitDBValidationError],
      [429, GitDBRateLimitError],
      [503, GitDBUnavailableError],
    ] as const;

    for (const [status, ErrClass] of statusToClass) {
      const db = new GitDB({
        endpoint: 'http://127.0.0.1:3000',
        apiKey: 'gdb_live_key',
        maxReadRetries: 0,
        fetchFn: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                error: { code: 'ERR', message: `Status ${status}`, retryable: false },
              }),
              { status, headers: { 'content-type': 'application/json' } }
            )
          ),
      });
      const Item = db.model('items', new Schema({ name: String }));
      await expect(
        Item.updateById('507f1f77bcf86cd799439011', { name: 'x' }, { revision: 'r1' })
      ).rejects.toBeInstanceOf(ErrClass);
    }

    // Timeout mapping
    const slowDb = new GitDB({
      endpoint: 'http://127.0.0.1:3000',
      apiKey: 'gdb_live_key',
      timeoutMs: 100,
      maxReadRetries: 0,
      fetchFn: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const reason: unknown = init.signal?.reason;
            reject(
              reason instanceof Error ? reason : new DOMException('Timed out', 'TimeoutError')
            );
          });
        }),
    });
    const Slow = slowDb.model('slow', new Schema({ name: String }));
    await expect(Slow.findById('507f1f77bcf86cd799439011')).rejects.toBeInstanceOf(
      GitDBTimeoutError
    );

    // Caller immediate abort
    const ac = new AbortController();
    ac.abort();
    await expect(
      Slow.findById('507f1f77bcf86cd799439011', { signal: ac.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('scopes useDb() and db() handles cleanly to /api/v1/databases/:db/... endpoints', async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(`${init?.method ?? 'GET'} ${url}`);

      if (url.endsWith('/databases')) {
        return Promise.resolve(
          new Response(JSON.stringify({ databases: [{ name: 'default' }, { name: 'app_a' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            document: { _id: '507f1f77bcf86cd799439011', name: 'Ada' },
            revision: 'rev1',
            path: 'databases/app_a/collections/users/aa/507f1f77bcf86cd799439011.json',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
    };

    const client = new GitDB({
      endpoint: 'http://127.0.0.1:3000',
      apiKey: 'gdb_live_key',
      fetchFn: mockFetch,
    });

    const dbs = await client.listDatabases();
    expect(dbs.map((d) => d.name)).toContain('app_a');

    const UserA = client.useDb('app_a').model('users', new Schema({ name: String }));
    await UserA.create({ name: 'Ada' });

    const UserDefault = client.model('users', new Schema({ name: String }));
    await UserDefault.create({ name: 'Bob' });

    expect(requestedUrls).toEqual([
      'GET http://127.0.0.1:3000/api/v1/databases',
      'POST http://127.0.0.1:3000/api/v1/databases/app_a/collections/users/documents',
      'POST http://127.0.0.1:3000/api/v1/collections/users/documents',
    ]);
  });
});
