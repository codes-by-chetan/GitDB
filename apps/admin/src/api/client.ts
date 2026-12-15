export interface SetupStateSummary {
  needsAdminPassword: boolean;
  isBootstrapActive: boolean;
  hasEnvPat: boolean;
  hasPat: boolean;
  maskedPat: string | null;
  hasRepo: boolean;
  repository: string | null;
  owner: string | null;
  repo: string | null;
  branch: string | null;
  privateRepo: boolean | null;
  lifecycleState: 'booting' | 'awaiting-github-setup' | 'ready' | 'degraded' | 'draining';
}

export interface SessionStateResponse {
  authenticated: boolean;
  user?: string;
  csrfToken?: string;
  setupState: SetupStateSummary;
}

export interface RepositorySummaryDto {
  owner: string;
  name: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  permissions: { pull: boolean; push: boolean; admin: boolean };
}

export interface ApiKeySummaryDto {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  collections?: string[];
  createdAt: string;
  revokedAt?: string;
  expiresAt?: string;
}

export interface MemoryStatusDto {
  profile: 'constrained' | 'auto' | 'capped';
  userCapMb: number | null;
  hardwareCeilingMb: number;
  availableHeadroomMb: number;
  effectiveCeilingMb: number;
  restartRequired: boolean;
  workerHeapLimitMb: number;
  targetWorkerHeapMb: number;
  currentUsage: {
    rssMb: number;
    heapUsedMb: number;
    externalMb: number;
    arrayBuffersMb: number;
  };
  partitions: {
    baselineMb: number;
    gitReserveMb: number;
    buffersMb: number;
    cacheMb: number;
    metadataMb: number;
    workingTargetMb: number;
    gitPackWindowMemoryMb: number;
    gitPackSizeLimitMb: number;
    gitDeltaBaseCacheLimitMb: number;
  };
  pressure: {
    level: 'normal' | 'soft' | 'critical';
    rssRatio: number;
    pressureEvictionsTotal: number;
    shedNonEssentialReads: boolean;
  };
}

export interface RepoSettingsDto {
  version: 1;
  desiredMode: 'github-api' | 'local-git';
  memory: {
    mode: 'constrained' | 'auto' | 'capped';
    userCapMb?: number;
  };
  cache: {
    freshnessPolicy: 'bounded-ttl' | 'manual-refresh' | 'verify-head';
    ttlMs: number;
  };
  sync: {
    fetchIntervalMs: number;
  };
  rateLimit: {
    maxConcurrent: number;
    writePacingMs: number;
  };
  limits: {
    maxDocumentBytes: number;
    maxNestingDepth: number;
    defaultListLimit: number;
    maxListLimit: number;
    requireIfMatch: boolean;
  };
  timeouts: {
    requestTimeoutMs: number;
    lockWaitTimeoutMs: number;
    shutdownGraceMs: number;
  };
}

export interface DatabaseSummaryDto {
  name: string;
  createdAt: string | null;
  legacyRootLayout: boolean;
  schemaMode?: 'flex' | 'strict';
}

export interface CollectionAuditResultDto {
  database: string;
  collection: string;
  hasSchema: boolean;
  schemaMode: 'flex' | 'strict';
  scanned: number;
  validCount: number;
  invalidCount: number;
  truncated: boolean;
  nextCursor?: string;
  invalidSamples: Array<{
    _id: string;
    issues: Array<{ path: string; message: string; code: string }>;
  }>;
}

export interface IndexRebuildResultDto {
  database: string;
  collection: string;
  dryRun: boolean;
  rebuilt: boolean;
  scannedDocuments: number;
  validMarkers: number;
  missingMarkers: string[];
  staleMarkers: string[];
  duplicates: Array<{
    indexName: string;
    fields: Record<string, unknown>;
    docIds: string[];
  }>;
  commitSha?: string;
}

export interface DbRoleAssignmentDto {
  role: string;
  db: string;
}

export interface DbPrivilegeDto {
  resource: {
    db: string;
    collection?: string;
  };
  actions: string[];
}

export interface DbUserSummaryDto {
  id: string;
  username: string;
  authDatabase: string;
  roles: DbRoleAssignmentDto[];
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BuiltInRoleDto {
  role: string;
  scope: string;
  description: string;
  actions: string[];
}

export interface CustomRoleDto {
  role: string;
  db: string;
  privileges: DbPrivilegeDto[];
  inheritedRoles: DbRoleAssignmentDto[];
  createdAt: string;
  updatedAt: string;
}

export interface DbRolesResponseDto {
  builtInRoles: BuiltInRoleDto[];
  customRoles: CustomRoleDto[];
  availableActions?: string[];
}

export type IpRuleScopeDto = 'all' | 'data-api' | 'admin-ui';
export type NetworkAclModeDto = 'allow-all' | 'allowlist';

export interface IpAllowlistRuleDto {
  id: string;
  cidr: string;
  comment?: string;
  scope: IpRuleScopeDto;
  enabled: boolean;
  expiresAt?: string;
  createdAt: string;
}

export interface NetworkPolicyResponseDto {
  version: number;
  mode: NetworkAclModeDto;
  trustedProxyCidrs: string[];
  rules: IpAllowlistRuleDto[];
  updatedAt: string;
  detectedClientIp: string;
  bypassEnvActive: boolean;
}

export class AdminApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let inMemoryCsrfToken: string | undefined;

export function setCsrfToken(token: string | undefined): void {
  inMemoryCsrfToken = token;
}

export function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

export async function adminFetch<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (method !== 'GET' && inMemoryCsrfToken) {
    headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }

  const res = await fetch(path, {
    method,
    credentials: 'include',
    headers,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    let code = 'HTTP_ERROR';
    try {
      const parsed = (await res.json()) as {
        error?: {
          message?: string;
          code?: string;
          details?: {
            issues?: Array<{ path?: string; code?: string; message?: string }>;
          };
        };
      };
      if (parsed.error?.message) msg = parsed.error.message;
      if (parsed.error?.code) code = parsed.error.code;
      const issueMessages = (parsed.error?.details?.issues ?? [])
        .map((issue) => {
          const text = typeof issue.message === 'string' ? issue.message.trim() : '';
          if (!text) return '';
          if (issue.path && issue.path !== '[REDACTED]' && !text.includes(issue.path)) {
            return `${issue.path}: ${text}`;
          }
          return text;
        })
        .filter((item): item is string => item.length > 0);
      if (issueMessages.length > 0) {
        const uniqueIssues = [...new Set(issueMessages)];
        const preview = uniqueIssues.slice(0, 3).join('; ');
        const extra = uniqueIssues.length > 3 ? `; +${uniqueIssues.length - 3} more` : '';
        msg = `${msg} ${preview}${extra}`;
      }
    } catch {
      // ignore non-JSON error
    }
    throw new AdminApiError(msg, res.status, code);
  }

  return (await res.json()) as T;
}
