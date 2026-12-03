import { describe, expect, it } from 'vitest';
import { GitHubGraphQLBatchReader, GitHubRestClient } from '../src/index.js';

describe('GitHubGraphQLBatchReader', () => {
  it('batches aliased object lookups safely across chunks', async () => {
    const mockFetch: typeof fetch = (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toBe('https://api.github.com/graphql');
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const body = JSON.parse(rawBody) as { query: string };
      expect(body.query).toContain('repository(owner: $owner, name: $name)');

      const payload = {
        data: {
          repository: {
            f0: { oid: 'sha_0', text: '{"_id":"0"}' },
            f1: null,
          },
        },
      };
      return Promise.resolve(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    };

    const client = new GitHubRestClient({
      pat: 'github_pat_test_123456',
      fetchFn: mockFetch,
    });
    const reader = new GitHubGraphQLBatchReader({
      owner: 'alice',
      repo: 'data',
      branch: 'main',
      client,
      maxBatchSize: 2,
    });

    const result = await reader.fetchFiles([
      'collections/users/00/a.json',
      'collections/users/ff/missing.json',
    ]);
    expect(result.get('collections/users/00/a.json')).toEqual({
      revision: 'sha_0',
      text: '{"_id":"0"}',
    });
    expect(result.get('collections/users/ff/missing.json')).toBeNull();
  });
});
