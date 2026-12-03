import { ProviderError } from '@gitdb/core';
import type { GitHubRestClient } from './client.js';

export interface BatchBlobContent {
  revision: string;
  text: string | null;
}

export interface GraphQLBatchReaderOptions {
  owner: string;
  repo: string;
  branch: string;
  client: GitHubRestClient;
  maxBatchSize?: number | undefined;
}

interface GraphQLResponseShape {
  data?: {
    repository?: Record<
      string,
      {
        oid?: string | undefined;
        text?: string | null | undefined;
      } | null
    > | null;
  };
  errors?: Array<{ message?: string | undefined }> | undefined;
}

/**
 * Opt-in GitHub GraphQL alias batch reader for loading multiple known blob paths in one HTTP call.
 * Disabled by default in favor of deterministic REST Contents/Trees calls unless explicitly enabled.
 */
export class GitHubGraphQLBatchReader {
  private readonly owner: string;
  private readonly repo: string;
  private readonly branch: string;
  private readonly client: GitHubRestClient;
  private readonly maxBatchSize: number;

  constructor(options: GraphQLBatchReaderOptions) {
    this.owner = options.owner;
    this.repo = options.repo;
    this.branch = options.branch;
    this.client = options.client;
    this.maxBatchSize = Math.max(1, Math.min(options.maxBatchSize ?? 25, 50));
  }

  /**
   * Fetches up to `maxBatchSize` paths per request using aliased `repository.object(expression: ...)` queries.
   */
  public async fetchFiles(
    paths: readonly string[],
    signal?: AbortSignal
  ): Promise<Map<string, BatchBlobContent | null>> {
    const out = new Map<string, BatchBlobContent | null>();
    if (paths.length === 0) {
      return out;
    }

    for (let offset = 0; offset < paths.length; offset += this.maxBatchSize) {
      const chunk = paths.slice(offset, offset + this.maxBatchSize);
      const aliasMap = new Map<string, string>();

      const selections = chunk.map((filePath, idx) => {
        const alias = `f${idx}`;
        aliasMap.set(alias, filePath);
        const cleanPath = filePath.replace(/^\/+/, '');
        const expressionLiteral = JSON.stringify(`${this.branch}:${cleanPath}`);
        return `${alias}: object(expression: ${expressionLiteral}) { ... on Blob { oid text } }`;
      });

      const query = `query GitDBBatchRead($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${selections.join(' ')} } }`;

      const res = await this.client.request<GraphQLResponseShape>('/graphql', {
        method: 'POST',
        body: {
          query,
          variables: { owner: this.owner, name: this.repo },
        },
        signal,
      });

      if (res.errors && res.errors.length > 0 && !res.data?.repository) {
        const firstMsg = res.errors[0]?.message ?? 'GraphQL batch query failed.';
        throw new ProviderError(firstMsg, { httpStatus: 502, retryable: true });
      }

      const repoObj = res.data?.repository ?? {};
      for (const [alias, filePath] of aliasMap.entries()) {
        const node = repoObj[alias];
        if (!node || typeof node.oid !== 'string') {
          out.set(filePath, null);
        } else {
          out.set(filePath, {
            revision: node.oid,
            text: node.text ?? null,
          });
        }
      }
    }

    return out;
  }
}
