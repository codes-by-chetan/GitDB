import {
  ConflictError,
  NotFoundError,
  ProviderError,
  type BatchCommitOptions,
  type BatchCommitResult,
  type CommitBatchOperation,
  type CommitResult,
  type ControlPlaneFile,
  type ControlPlaneRepoProvider,
  type CreateRepositoryInput,
  type DeleteResult,
  type ListPathsResult,
  type ProviderHealth,
  type RepositoryHead,
  type RepositorySummary,
  type RepositoryTreeResult,
  type StorageProvider,
  type StoredDocument,
  type TreeInspectionProvider,
  type WriteOperationOptions,
  type WritePrecondition,
} from '@gitdb/core';
import { isValidObjectId, sanitizePayload } from '@gitdb/schema';
import { encodeRepoPath, GitHubRestClient } from './client.js';
import { applyGitHubBatchCommit } from './git-data-batch.js';
import { listPathsFromTrees } from './list-paths.js';

interface ContentsApiGetResponse {
  type: string;
  sha: string;
  path: string;
  content?: string | undefined;
  encoding?: string | undefined;
}

interface ContentsApiMutationResponse {
  content?: { sha?: string | undefined } | null | undefined;
  commit?:
    { sha?: string | undefined; tree?: { sha?: string | undefined } | undefined } | undefined;
}

interface GitHubRepoResponse {
  name: string;
  full_name: string;
  private: boolean;
  default_branch: string;
  owner: { login: string };
  permissions?: {
    pull?: boolean | undefined;
    push?: boolean | undefined;
    admin?: boolean | undefined;
  };
}

export interface GitHubProviderConfig {
  owner: string;
  repo: string;
  branch: string;
  client: GitHubRestClient;
  maxApiCallsPerList?: number | undefined;
}

function mapRepoSummary(raw: GitHubRepoResponse): RepositorySummary {
  return {
    owner: raw.owner.login,
    name: raw.name,
    fullName: raw.full_name,
    private: raw.private,
    defaultBranch: raw.default_branch,
    permissions: {
      pull: Boolean(raw.permissions?.pull),
      push: Boolean(raw.permissions?.push),
      admin: Boolean(raw.permissions?.admin),
    },
  };
}

function extractDocumentIdFromPath(repoPath: string): string {
  const file = repoPath.split('/').pop() ?? '';
  const id = file.endsWith('.json') ? file.slice(0, -5) : file;
  return isValidObjectId(id) ? id : file;
}

interface GitTreeEntryResponse {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number | undefined;
}

interface GitTreeApiResponse {
  sha: string;
  tree: GitTreeEntryResponse[];
  truncated?: boolean | undefined;
}

/**
 * GitHub REST API storage provider implementing `StorageProvider`, `ControlPlaneRepoProvider`,
 * and `TreeInspectionProvider`.
 */
export class GitHubStorageProvider
  implements StorageProvider, ControlPlaneRepoProvider, TreeInspectionProvider
{
  private readonly owner: string;
  private readonly repo: string;
  private readonly branch: string;
  private readonly client: GitHubRestClient;
  private readonly maxApiCallsPerList: number;

  constructor(config: GitHubProviderConfig) {
    this.owner = config.owner;
    this.repo = config.repo;
    this.branch = config.branch;
    this.client = config.client;
    this.maxApiCallsPerList = config.maxApiCallsPerList ?? 25;
  }

  private repoBase(): string {
    return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
  }

  private async readRawFile(
    path: string,
    signal?: AbortSignal
  ): Promise<{ content: string; revision: string } | null> {
    let res: ContentsApiGetResponse | ContentsApiGetResponse[];
    try {
      res = await this.client.request<ContentsApiGetResponse | ContentsApiGetResponse[]>(
        `${this.repoBase()}/contents/${encodeRepoPath(path)}?ref=${encodeURIComponent(this.branch)}`,
        { signal }
      );
    } catch (err) {
      if (err instanceof NotFoundError) {
        return null;
      }
      throw err;
    }

    if (Array.isArray(res) || res.type !== 'file') {
      throw new ProviderError(`Expected file at "${path}" but received non-file entry.`);
    }

    if (res.content !== undefined && res.encoding === 'base64') {
      const decoded = Buffer.from(res.content.replace(/\n/g, ''), 'base64').toString('utf8');
      return { content: decoded, revision: res.sha };
    }

    // Fallback to Git Blobs API when Contents API omits content (e.g., files > 1 MB).
    const blob = await this.client.request<{ content: string; encoding: string }>(
      `${this.repoBase()}/git/blobs/${res.sha}`,
      { signal }
    );
    if (blob.encoding !== 'base64') {
      throw new ProviderError(`Unsupported blob encoding "${blob.encoding}" at "${path}".`);
    }
    return {
      content: Buffer.from(blob.content.replace(/\n/g, ''), 'base64').toString('utf8'),
      revision: res.sha,
    };
  }

  public async getDocument(path: string, signal?: AbortSignal): Promise<StoredDocument | null> {
    const raw = await this.readRawFile(path, signal);
    if (!raw) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.content);
    } catch (err) {
      throw new ProviderError(`Corrupted JSON document at "${path}".`, { cause: err });
    }

    const sanitized = sanitizePayload(parsed);
    const id = extractDocumentIdFromPath(path);
    return {
      id,
      path,
      revision: raw.revision,
      value: sanitized,
    };
  }

  public async putDocument(
    path: string,
    value: Record<string, unknown>,
    precondition: WritePrecondition,
    options: WriteOperationOptions = {}
  ): Promise<CommitResult> {
    const content = JSON.stringify(value, null, 2) + '\n';
    return this.writeRawFile(
      path,
      content,
      precondition,
      options.commitMessage ?? `gitdb: upsert ${path}`,
      options.signal
    );
  }

  private async writeRawFile(
    path: string,
    content: string,
    precondition: WritePrecondition,
    message: string,
    signal?: AbortSignal
  ): Promise<CommitResult> {
    const body: Record<string, unknown> = {
      message,
      branch: this.branch,
      content: Buffer.from(content, 'utf8').toString('base64'),
    };
    if (precondition.kind === 'revision') {
      body['sha'] = precondition.revision;
    }

    let res: ContentsApiMutationResponse;
    try {
      res = await this.client.request<ContentsApiMutationResponse>(
        `${this.repoBase()}/contents/${encodeRepoPath(path)}`,
        {
          method: 'PUT',
          body,
          signal,
        }
      );
    } catch (err) {
      if (
        precondition.kind === 'absent' &&
        err instanceof ProviderError &&
        err.httpStatus === 422
      ) {
        throw new ConflictError(`Resource already exists at "${path}".`, undefined, err);
      }
      throw err;
    }

    const revision = res.content?.sha;
    if (!revision) {
      throw new ProviderError(`GitHub commit response missing blob SHA for "${path}".`);
    }

    return {
      revision,
      commitSha: res.commit?.sha,
      treeSha: res.commit?.tree?.sha,
    };
  }

  public async deleteDocument(
    path: string,
    expectedRevision: string,
    options: WriteOperationOptions = {}
  ): Promise<DeleteResult> {
    const res = await this.client.request<ContentsApiMutationResponse>(
      `${this.repoBase()}/contents/${encodeRepoPath(path)}`,
      {
        method: 'DELETE',
        body: {
          message: options.commitMessage ?? `gitdb: delete ${path}`,
          branch: this.branch,
          sha: expectedRevision,
        },
        signal: options.signal,
      }
    );

    return {
      commitSha: res.commit?.sha,
      treeSha: res.commit?.tree?.sha,
    };
  }

  public async applyBatch(
    operations: readonly CommitBatchOperation[],
    options: BatchCommitOptions = {}
  ): Promise<BatchCommitResult> {
    return applyGitHubBatchCommit(
      this.client,
      { owner: this.owner, repo: this.repo, branch: this.branch },
      operations,
      options
    );
  }

  public async listPaths(
    prefix: string,
    cursor?: string,
    limit?: number,
    signal?: AbortSignal
  ): Promise<ListPathsResult> {
    return listPathsFromTrees(this.client, {
      owner: this.owner,
      repo: this.repo,
      branch: this.branch,
      prefix,
      cursor,
      limit,
      maxApiCallsPerList: this.maxApiCallsPerList,
      signal,
    });
  }

  public async getRepositoryHead(signal?: AbortSignal): Promise<RepositoryHead> {
    const ref = await this.client.request<{ object: { sha: string } }>(
      `${this.repoBase()}/git/ref/heads/${encodeURIComponent(this.branch)}`,
      { signal }
    );
    const commit = await this.client.request<{ sha: string; tree: { sha: string } }>(
      `${this.repoBase()}/git/commits/${ref.object.sha}`,
      { signal }
    );
    return {
      commitSha: commit.sha,
      treeSha: commit.tree.sha,
    };
  }

  public async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const repoInfo = await this.client.request<GitHubRepoResponse>(this.repoBase(), { signal });
    const summary = mapRepoSummary(repoInfo);

    let branchAccessible = false;
    try {
      await this.client.request(`${this.repoBase()}/branches/${encodeURIComponent(this.branch)}`, {
        signal,
      });
      branchAccessible = true;
    } catch (err) {
      if (!(err instanceof NotFoundError)) {
        throw err;
      }
    }

    return {
      ok: summary.permissions.push && branchAccessible,
      details: {
        owner: summary.owner,
        repo: summary.name,
        branch: this.branch,
        private: summary.private,
        branchAccessible,
        permissions: summary.permissions,
      },
    };
  }

  public async getAuthenticatedUser(signal?: AbortSignal): Promise<{ login: string }> {
    const user = await this.client.request<{ login: string }>('/user', { signal });
    return { login: user.login };
  }

  public async getRepositoryMetadata(owner: string, repo: string): Promise<RepositorySummary> {
    const info = await this.client.request<GitHubRepoResponse>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
    );
    return mapRepoSummary(info);
  }

  public async listAccessibleRepositories(page = 1, perPage = 50): Promise<RepositorySummary[]> {
    const repos = await this.client.request<GitHubRepoResponse[]>(
      `/user/repos?sort=updated&per_page=${perPage}&page=${page}`
    );
    return repos.map(mapRepoSummary);
  }

  public async createPrivateRepository(input: CreateRepositoryInput): Promise<RepositorySummary> {
    let endpoint = '/user/repos';
    const requestedOwner = input.owner?.trim();
    if (requestedOwner) {
      const me = await this.getAuthenticatedUser();
      if (me.login.toLowerCase() !== requestedOwner.toLowerCase()) {
        endpoint = `/orgs/${encodeURIComponent(requestedOwner)}/repos`;
      }
    }

    const created = await this.client.request<GitHubRepoResponse>(endpoint, {
      method: 'POST',
      body: {
        name: input.name,
        description: input.description ?? 'GitDB data repository',
        private: true,
        auto_init: input.autoInit ?? true,
      },
    });
    return mapRepoSummary(created);
  }

  public async readControlFile(
    path: string,
    signal?: AbortSignal
  ): Promise<ControlPlaneFile | null> {
    const raw = await this.readRawFile(path, signal);
    if (!raw) return null;
    return {
      path,
      revision: raw.revision,
      content: raw.content,
    };
  }

  public async writeControlFile(
    path: string,
    content: string,
    precondition: WritePrecondition,
    options: WriteOperationOptions = {}
  ): Promise<CommitResult> {
    return this.writeRawFile(
      path,
      content,
      precondition,
      options.commitMessage ?? `gitdb: update ${path}`,
      options.signal
    );
  }

  public async listControlFiles(prefix: string, signal?: AbortSignal): Promise<string[]> {
    let entries: ContentsApiGetResponse | ContentsApiGetResponse[];
    try {
      entries = await this.client.request<ContentsApiGetResponse | ContentsApiGetResponse[]>(
        `${this.repoBase()}/contents/${encodeRepoPath(prefix)}?ref=${encodeURIComponent(this.branch)}`,
        { signal }
      );
    } catch (err) {
      if (err instanceof NotFoundError) {
        return [];
      }
      throw err;
    }

    if (!Array.isArray(entries)) {
      return entries.type === 'file' ? [entries.path] : [];
    }
    return entries.filter((entry) => entry.type === 'file').map((entry) => entry.path);
  }

  public async getTree(
    treeSha: string,
    options: { recursive?: boolean | undefined; signal?: AbortSignal | undefined } = {}
  ): Promise<RepositoryTreeResult> {
    const query = options.recursive ? '?recursive=1' : '';
    const res = await this.client.request<GitTreeApiResponse>(
      `${this.repoBase()}/git/trees/${encodeURIComponent(treeSha)}${query}`,
      { signal: options.signal }
    );
    return {
      sha: res.sha,
      truncated: Boolean(res.truncated),
      entries: res.tree.map((entry) => ({
        path: entry.path,
        type: entry.type,
        sha: entry.sha,
        ...(entry.size !== undefined ? { size: entry.size } : {}),
      })),
    };
  }
}
