/** Git blob SHA or storage-provider revision token. */
export type Revision = string;

export type StorageMode = 'github-api' | 'local-git';

export type EngineLifecycleState =
  'booting' | 'awaiting-github-setup' | 'ready' | 'degraded' | 'draining';

export interface StoredDocument {
  id: string;
  path: string;
  revision: Revision;
  observedCommitSha?: string | undefined;
  value: Record<string, unknown>;
}

export type WritePrecondition = { kind: 'absent' } | { kind: 'revision'; revision: string };
export type BatchWritePrecondition = WritePrecondition | { kind: 'any' };

export interface CommitResult {
  revision: string;
  commitSha?: string | undefined;
  treeSha?: string | undefined;
}

export interface DeleteResult {
  commitSha?: string | undefined;
  treeSha?: string | undefined;
}

export interface BatchPutOperation {
  kind: 'put';
  path: string;
  content: string | Record<string, unknown>;
  precondition: BatchWritePrecondition;
}

export interface BatchDeleteOperation {
  kind: 'delete';
  path: string;
  expectedRevision?: string | undefined;
  allowMissing?: boolean | undefined;
}

export type CommitBatchOperation = BatchPutOperation | BatchDeleteOperation;

export interface BatchCommitOptions {
  commitMessage?: string | undefined;
  expectedHeadCommitSha?: string | undefined;
  maxBatchOps?: number | undefined;
  maxBatchBytes?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface BatchCommitResult {
  commitSha: string;
  treeSha: string;
  revisions: Record<string, string>;
  deletedPaths: string[];
}

export interface ListPathsResult {
  paths: string[];
  nextCursor?: string | undefined;
}

export interface RepositoryHead {
  commitSha: string;
  treeSha: string;
}

export interface ProviderHealth {
  ok: boolean;
  details?: Record<string, unknown> | undefined;
}

export interface WriteOperationOptions {
  commitMessage?: string | undefined;
  signal?: AbortSignal | undefined;
}

/**
 * Framework-independent persistence interface implemented by `github-api` and `local-git` providers.
 */
export interface StorageProvider {
  getDocument(path: string, signal?: AbortSignal): Promise<StoredDocument | null>;
  putDocument(
    path: string,
    value: Record<string, unknown>,
    precondition: WritePrecondition,
    options?: WriteOperationOptions
  ): Promise<CommitResult>;
  deleteDocument(
    path: string,
    expectedRevision: string,
    options?: WriteOperationOptions
  ): Promise<DeleteResult>;
  applyBatch?(
    operations: readonly CommitBatchOperation[],
    options?: BatchCommitOptions
  ): Promise<BatchCommitResult>;
  listPaths(
    prefix: string,
    cursor?: string,
    limit?: number,
    signal?: AbortSignal
  ): Promise<ListPathsResult>;
  getRepositoryHead(signal?: AbortSignal): Promise<RepositoryHead>;
  health(signal?: AbortSignal): Promise<ProviderHealth>;
}

export interface RepositorySummary {
  owner: string;
  name: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  permissions: {
    pull: boolean;
    push: boolean;
    admin: boolean;
  };
}

export interface CreateRepositoryInput {
  owner?: string | undefined;
  name: string;
  description?: string | undefined;
  private: true;
  autoInit?: boolean | undefined;
}

export interface ControlPlaneFile {
  path: string;
  revision: Revision;
  content: string;
}

export interface RepositoryTreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number | undefined;
}

export interface RepositoryTreeResult {
  sha: string;
  entries: RepositoryTreeEntry[];
  truncated: boolean;
}

/**
 * Optional provider capability for inspecting raw Git tree objects cleanly.
 */
export interface TreeInspectionProvider {
  getTree(
    treeSha: string,
    options?: { recursive?: boolean | undefined; signal?: AbortSignal | undefined }
  ): Promise<RepositoryTreeResult>;
}

/**
 * Extended provider contract for reading/writing `.gitdb/*` control-plane files and repository inspection.
 */
export interface ControlPlaneRepoProvider {
  getRepositoryMetadata(owner: string, repo: string): Promise<RepositorySummary>;
  listAccessibleRepositories(page?: number, perPage?: number): Promise<RepositorySummary[]>;
  createPrivateRepository(input: CreateRepositoryInput): Promise<RepositorySummary>;
  readControlFile(path: string, signal?: AbortSignal): Promise<ControlPlaneFile | null>;
  writeControlFile(
    path: string,
    content: string,
    precondition: WritePrecondition,
    options?: WriteOperationOptions
  ): Promise<CommitResult>;
  listControlFiles(prefix: string, signal?: AbortSignal): Promise<string[]>;
}
