import {
  DEFAULT_COLLECTIONS_ROOT,
  DEFAULT_DATABASE_NAME,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_MAX_NESTING_DEPTH,
  sanitizePayload,
  validateCollectionsRoot,
  validateDatabaseName,
  type DocumentLayout,
  type SerializedSchema,
} from '@gitdb/schema';
import { ConfigurationError } from '../errors/domain-error.js';
import type { StorageMode } from './provider.js';

export const REPO_FORMAT_VERSION = 1 as const;
export const SETTINGS_VERSION = 1 as const;
export const DATABASES_VERSION = 1 as const;
export const AUTH_FILE_VERSION = 1 as const;
export const SECRETS_FILE_VERSION = 1 as const;
export const SECURITY_NETWORK_VERSION = 1 as const;

export const MIN_MEMORY_CAP_MB = 256;

export const CONTROL_PLANE_PATHS = {
  CONFIG: '.gitdb/config.json',
  SETTINGS: '.gitdb/settings.json',
  DATABASES: '.gitdb/databases.json',
  AUTH: '.gitdb/auth.json',
  SECRETS: '.gitdb/secrets.enc.json',
  SECURITY_NETWORK: '.gitdb/security-network.json',
  SCHEMAS_DIR: '.gitdb/schemas',
  DATABASES_DIR: '.gitdb/databases',
} as const;

export type MemoryProfileMode = 'constrained' | 'auto' | 'capped';
export type CacheFreshnessPolicy = 'bounded-ttl' | 'manual-refresh' | 'verify-head';
export type SchemaGovernanceMode = 'flex' | 'strict';

export interface RepoConfigFile {
  formatVersion: 1;
  idType: 'objectid';
  documentLayout: DocumentLayout;
  collectionsRoot: string;
}

export interface MemorySettings {
  mode: MemoryProfileMode;
  userCapMb?: number | undefined;
}

export interface CacheSettings {
  freshnessPolicy: CacheFreshnessPolicy;
  ttlMs: number;
}

export interface SyncSettings {
  fetchIntervalMs: number;
}

export interface RateLimitSettings {
  maxConcurrent: number;
  writePacingMs: number;
}

export interface ServerLimitsSettings {
  maxDocumentBytes: number;
  maxNestingDepth: number;
  defaultListLimit: number;
  maxListLimit: number;
  requireIfMatch: boolean;
  schemaMode?: SchemaGovernanceMode | undefined;
  maxCascadeDocs?: number | undefined;
  maxCascadeDepth?: number | undefined;
  maxPopulateIds?: number | undefined;
  maxScanDocs?: number | undefined;
  maxApiCallsPerQuery?: number | undefined;
  maxBulkMutationDocs?: number | undefined;
}

export interface ServerTimeoutsSettings {
  requestTimeoutMs: number;
  lockWaitTimeoutMs: number;
  shutdownGraceMs: number;
}

export interface RepoSettingsFile {
  version: 1;
  desiredMode: StorageMode;
  memory: MemorySettings;
  cache: CacheSettings;
  sync: SyncSettings;
  rateLimit: RateLimitSettings;
  limits: ServerLimitsSettings;
  timeouts: ServerTimeoutsSettings;
}

export interface RepoDatabaseEntry {
  name: string;
  createdAt: string;
  legacyRootLayout?: boolean | undefined;
  schemaMode?: SchemaGovernanceMode | undefined;
}

export interface RepoDatabasesFile {
  version: 1;
  defaultDatabase: string;
  databases: Record<string, RepoDatabaseEntry>;
}

export interface RepoApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  hash: string;
  scopes: string[];
  databases?: string[] | undefined;
  collections?: string[] | undefined;
  createdAt: string;
  revokedAt?: string | undefined;
  expiresAt?: string | undefined;
}

export const DB_ACTIONS = [
  'find',
  'insert',
  'update',
  'remove',
  'listCollections',
  'createCollection',
  'dropCollection',
  'createIndex',
  'modifySchema',
  'createUser',
  'grantRole',
] as const;

export type DbAction = (typeof DB_ACTIONS)[number];

export interface DbRoleAssignment {
  role: string;
  db: string;
}

export interface DbPrivilege {
  resource: {
    db: string;
    collection?: string | undefined;
  };
  actions: DbAction[];
}

export interface CustomRoleRecord {
  role: string;
  db: string;
  privileges: DbPrivilege[];
  inheritedRoles: DbRoleAssignment[];
  createdAt: string;
  updatedAt: string;
}

export interface DbUserRecord {
  id: string;
  username: string;
  authDatabase: string;
  passwordHash: string;
  roles: DbRoleAssignment[];
  disabled?: boolean | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface RepoAuthFile {
  version: 1 | 2;
  admin: {
    username: string;
    passwordHash: string;
    updatedAt: string;
  };
  apiKeys: RepoApiKeyRecord[];
  dbUsers?: DbUserRecord[] | undefined;
  customRoles?: CustomRoleRecord[] | undefined;
}

export interface RepoEncryptedSecretsFile {
  version: 1;
  algorithm: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
  updatedAt: string;
}

export interface RepoSchemaFile {
  database?: string | undefined;
  collection: string;
  schema: SerializedSchema;
  updatedAt: string;
}

export type IpRuleScope = 'all' | 'data-api' | 'admin-ui';
export type NetworkAclMode = 'allow-all' | 'allowlist';

export interface IpAllowRule {
  id: string;
  cidr: string;
  comment?: string | undefined;
  scope: IpRuleScope;
  enabled: boolean;
  expiresAt?: string | undefined;
  createdAt: string;
}

export interface RepoNetworkSecurityFile {
  version: 1;
  mode: NetworkAclMode;
  trustedProxyCidrs: string[];
  rules: IpAllowRule[];
}

const DISALLOWED_CONFIG_KEYS = new Set([
  'pat',
  'githubpat',
  'token',
  'apikey',
  'encryptionkey',
  'password',
  'passwordhash',
  'secret',
]);

/**
 * Asserts no secret-bearing key names appear anywhere in non-secret config/settings objects.
 */
export function assertNoSecretKeysInConfig(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoSecretKeysInConfig(item, `${path}[${idx}]`));
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (DISALLOWED_CONFIG_KEYS.has(key.toLowerCase())) {
        throw new ConfigurationError(
          `Disallowed secret field "${key}" found in non-secret repository config at "${path}".`
        );
      }
      assertNoSecretKeysInConfig(val, `${path}.${key}`);
    }
  }
}

export function createDefaultRepoConfig(
  layout: DocumentLayout = 'sha256-prefix-1x2'
): RepoConfigFile {
  return {
    formatVersion: REPO_FORMAT_VERSION,
    idType: 'objectid',
    documentLayout: layout,
    collectionsRoot: DEFAULT_COLLECTIONS_ROOT,
  };
}

export function createDefaultRepoDatabases(legacyRootForDefault = true): RepoDatabasesFile {
  return {
    version: DATABASES_VERSION,
    defaultDatabase: DEFAULT_DATABASE_NAME,
    databases: {
      [DEFAULT_DATABASE_NAME]: {
        name: DEFAULT_DATABASE_NAME,
        createdAt: new Date(0).toISOString(),
        ...(legacyRootForDefault ? { legacyRootLayout: true } : {}),
      },
    },
  };
}

export function validateRepoDatabases(raw: unknown): RepoDatabasesFile {
  let clean: Record<string, unknown>;
  try {
    clean = sanitizePayload(raw);
  } catch (err) {
    throw new ConfigurationError('Invalid .gitdb/databases.json payload.', undefined, err);
  }

  assertNoSecretKeysInConfig(clean);

  if (clean['version'] !== DATABASES_VERSION) {
    throw new ConfigurationError(
      `Unsupported .gitdb/databases.json version: ${String(clean['version'])}.`
    );
  }

  let defaultDatabase = DEFAULT_DATABASE_NAME;
  if (clean['defaultDatabase'] !== undefined) {
    try {
      defaultDatabase = validateDatabaseName(clean['defaultDatabase']);
    } catch (err) {
      throw new ConfigurationError(
        'Invalid defaultDatabase in .gitdb/databases.json.',
        undefined,
        err
      );
    }
  }

  const rawMap = clean['databases'];
  if (typeof rawMap !== 'object' || rawMap === null || Array.isArray(rawMap)) {
    throw new ConfigurationError('.gitdb/databases.json databases field must be an object.');
  }

  const databases: Record<string, RepoDatabaseEntry> = {};
  for (const [key, entryRaw] of Object.entries(rawMap as Record<string, unknown>)) {
    let validName: string;
    try {
      validName = validateDatabaseName(key);
    } catch (err) {
      throw new ConfigurationError(
        `Invalid database key "${key}" in .gitdb/databases.json.`,
        undefined,
        err
      );
    }
    if (typeof entryRaw !== 'object' || entryRaw === null || Array.isArray(entryRaw)) {
      throw new ConfigurationError(`Invalid database entry "${key}" in .gitdb/databases.json.`);
    }
    const entry = entryRaw as Record<string, unknown>;
    const rawSchemaMode = entry['schemaMode'];
    if (rawSchemaMode !== undefined && rawSchemaMode !== 'flex' && rawSchemaMode !== 'strict') {
      throw new ConfigurationError(
        `Invalid schemaMode for database "${validName}" in .gitdb/databases.json.`
      );
    }
    databases[validName] = {
      name: validName,
      createdAt:
        typeof entry['createdAt'] === 'string' && entry['createdAt']
          ? entry['createdAt']
          : new Date().toISOString(),
      ...(typeof entry['legacyRootLayout'] === 'boolean'
        ? { legacyRootLayout: entry['legacyRootLayout'] }
        : {}),
      ...(rawSchemaMode === 'flex' || rawSchemaMode === 'strict'
        ? { schemaMode: rawSchemaMode }
        : {}),
    };
  }

  if (!databases[defaultDatabase]) {
    databases[defaultDatabase] = {
      name: defaultDatabase,
      createdAt: new Date(0).toISOString(),
    };
  }

  return {
    version: DATABASES_VERSION,
    defaultDatabase,
    databases,
  };
}

export function createDefaultRepoNetworkSecurity(
  mode: NetworkAclMode = 'allow-all'
): RepoNetworkSecurityFile {
  return {
    version: SECURITY_NETWORK_VERSION,
    mode,
    trustedProxyCidrs: [],
    rules: [
      {
        id: 'default-loopback-v4',
        cidr: '127.0.0.1/32',
        comment: 'Default localhost IPv4',
        scope: 'all',
        enabled: true,
        createdAt: new Date(0).toISOString(),
      },
      {
        id: 'default-loopback-v6',
        cidr: '::1/128',
        comment: 'Default localhost IPv6',
        scope: 'all',
        enabled: true,
        createdAt: new Date(0).toISOString(),
      },
    ],
  };
}

export function validateRepoNetworkSecurity(raw: unknown): RepoNetworkSecurityFile {
  let clean: Record<string, unknown>;
  try {
    clean = sanitizePayload(raw);
  } catch (err) {
    throw new ConfigurationError('Invalid .gitdb/security-network.json payload.', undefined, err);
  }

  assertNoSecretKeysInConfig(clean);

  if (clean['version'] !== SECURITY_NETWORK_VERSION) {
    throw new ConfigurationError(
      `Unsupported .gitdb/security-network.json version: ${String(clean['version'])}.`
    );
  }

  const mode = clean['mode'] ?? 'allow-all';
  if (mode !== 'allow-all' && mode !== 'allowlist') {
    throw new ConfigurationError(`Invalid network security mode: ${JSON.stringify(mode)}.`);
  }

  const rawProxies = clean['trustedProxyCidrs'] ?? [];
  if (!Array.isArray(rawProxies) || rawProxies.some((p) => typeof p !== 'string' || !p.trim())) {
    throw new ConfigurationError('trustedProxyCidrs must be an array of non-empty CIDR strings.');
  }

  const rawRules = clean['rules'] ?? [];
  if (!Array.isArray(rawRules)) {
    throw new ConfigurationError('rules in .gitdb/security-network.json must be an array.');
  }

  const rules: IpAllowRule[] = [];
  for (let i = 0; i < rawRules.length; i++) {
    const r: unknown = rawRules[i];
    if (typeof r !== 'object' || r === null || Array.isArray(r)) {
      throw new ConfigurationError(`Invalid network rule at index ${i}.`);
    }
    const rec = r as Record<string, unknown>;
    if (typeof rec['id'] !== 'string' || !rec['id'].trim()) {
      throw new ConfigurationError(`Rule id at index ${i} must be a non-empty string.`);
    }
    if (typeof rec['cidr'] !== 'string' || !rec['cidr'].trim()) {
      throw new ConfigurationError(`Rule cidr at index ${i} must be a non-empty string.`);
    }
    const scope = rec['scope'] ?? 'all';
    if (scope !== 'all' && scope !== 'data-api' && scope !== 'admin-ui') {
      throw new ConfigurationError(`Invalid rule scope ${JSON.stringify(scope)} at index ${i}.`);
    }
    const expiresAt =
      typeof rec['expiresAt'] === 'string' && rec['expiresAt'].trim()
        ? rec['expiresAt'].trim()
        : undefined;
    if (expiresAt !== undefined && Number.isNaN(Date.parse(expiresAt))) {
      throw new ConfigurationError(`Invalid expiresAt timestamp in rule "${rec['id']}".`);
    }
    rules.push({
      id: rec['id'].trim(),
      cidr: rec['cidr'].trim(),
      ...(typeof rec['comment'] === 'string' && rec['comment'].trim()
        ? { comment: rec['comment'].trim() }
        : {}),
      scope,
      enabled: typeof rec['enabled'] === 'boolean' ? rec['enabled'] : true,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      createdAt:
        typeof rec['createdAt'] === 'string' && rec['createdAt'].trim()
          ? rec['createdAt'].trim()
          : new Date().toISOString(),
    });
  }

  return {
    version: SECURITY_NETWORK_VERSION,
    mode,
    trustedProxyCidrs: rawProxies.map((p: string) => p.trim()),
    rules,
  };
}

export function createDefaultRepoSettings(): RepoSettingsFile {
  return {
    version: SETTINGS_VERSION,
    desiredMode: 'github-api',
    memory: {
      mode: 'constrained',
    },
    cache: {
      freshnessPolicy: 'bounded-ttl',
      ttlMs: 60_000,
    },
    sync: {
      fetchIntervalMs: 60_000,
    },
    rateLimit: {
      maxConcurrent: 4,
      writePacingMs: 0,
    },
    limits: {
      maxDocumentBytes: DEFAULT_MAX_DOCUMENT_BYTES,
      maxNestingDepth: DEFAULT_MAX_NESTING_DEPTH,
      defaultListLimit: 20,
      maxListLimit: 100,
      requireIfMatch: true,
      maxCascadeDocs: 50,
      maxCascadeDepth: 3,
      maxPopulateIds: 50,
      maxScanDocs: 500,
      maxApiCallsPerQuery: 100,
      maxBulkMutationDocs: 50,
    },
    timeouts: {
      requestTimeoutMs: 15_000,
      lockWaitTimeoutMs: 10_000,
      shutdownGraceMs: 45_000,
    },
  };
}

/**
 * Validates `.gitdb/config.json` format version, layout, ID type, and path safety.
 */
export function validateRepoConfig(raw: unknown): RepoConfigFile {
  let clean: Record<string, unknown>;
  try {
    clean = sanitizePayload(raw);
  } catch (err) {
    throw new ConfigurationError('Invalid .gitdb/config.json payload.', undefined, err);
  }

  assertNoSecretKeysInConfig(clean);

  if (clean['formatVersion'] !== REPO_FORMAT_VERSION) {
    throw new ConfigurationError(
      `Unsupported .gitdb/config.json formatVersion: ${String(clean['formatVersion'])}.`
    );
  }

  if (clean['idType'] !== 'objectid') {
    throw new ConfigurationError(`Unsupported idType: ${String(clean['idType'])}.`);
  }

  const layout = clean['documentLayout'];
  if (layout !== 'sha256-prefix-1x2' && layout !== 'sha256-prefix-2x2') {
    throw new ConfigurationError(`Unsupported documentLayout: ${String(layout)}.`);
  }

  const rawRoot = clean['collectionsRoot'];
  if (typeof rawRoot !== 'string') {
    throw new ConfigurationError('collectionsRoot must be a string.');
  }

  let collectionsRoot: string;
  try {
    collectionsRoot = validateCollectionsRoot(rawRoot);
  } catch (err) {
    throw new ConfigurationError('Invalid collectionsRoot in .gitdb/config.json.', undefined, err);
  }

  return {
    formatVersion: REPO_FORMAT_VERSION,
    idType: 'objectid',
    documentLayout: layout,
    collectionsRoot,
  };
}

function asPositiveInt(value: unknown, fallback: number, name: string, min = 1): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new ConfigurationError(`Invalid settings value for "${name}".`);
  }
  return value;
}

/**
 * Validates and fills safe defaults for `.gitdb/settings.json`.
 */
export function validateRepoSettings(raw: unknown): RepoSettingsFile {
  let clean: Record<string, unknown>;
  try {
    clean = sanitizePayload(raw);
  } catch (err) {
    throw new ConfigurationError('Invalid .gitdb/settings.json payload.', undefined, err);
  }

  assertNoSecretKeysInConfig(clean);

  if (clean['version'] !== SETTINGS_VERSION) {
    throw new ConfigurationError(
      `Unsupported .gitdb/settings.json version: ${String(clean['version'])}.`
    );
  }

  const defaults = createDefaultRepoSettings();
  const desiredMode = clean['desiredMode'] ?? defaults.desiredMode;
  if (desiredMode !== 'github-api' && desiredMode !== 'local-git') {
    throw new ConfigurationError(`Invalid desiredMode: ${JSON.stringify(desiredMode)}.`);
  }

  const rawMemory = (clean['memory'] ?? {}) as Record<string, unknown>;
  const memMode = rawMemory['mode'] ?? defaults.memory.mode;
  if (memMode !== 'constrained' && memMode !== 'auto' && memMode !== 'capped') {
    throw new ConfigurationError(`Invalid memory.mode: ${JSON.stringify(memMode)}.`);
  }

  let userCapMb: number | undefined;
  if (rawMemory['userCapMb'] !== undefined) {
    userCapMb = asPositiveInt(rawMemory['userCapMb'], 512, 'memory.userCapMb', MIN_MEMORY_CAP_MB);
  } else if (memMode === 'capped') {
    throw new ConfigurationError('memory.userCapMb is required when memory.mode is "capped".');
  }

  const rawCache = (clean['cache'] ?? {}) as Record<string, unknown>;
  const freshnessPolicy = rawCache['freshnessPolicy'] ?? defaults.cache.freshnessPolicy;
  if (
    freshnessPolicy !== 'bounded-ttl' &&
    freshnessPolicy !== 'manual-refresh' &&
    freshnessPolicy !== 'verify-head'
  ) {
    throw new ConfigurationError(
      `Invalid cache.freshnessPolicy: ${JSON.stringify(freshnessPolicy)}.`
    );
  }

  const rawSync = (clean['sync'] ?? {}) as Record<string, unknown>;
  const rawRate = (clean['rateLimit'] ?? {}) as Record<string, unknown>;
  const rawLimits = (clean['limits'] ?? {}) as Record<string, unknown>;
  const rawTimeouts = (clean['timeouts'] ?? {}) as Record<string, unknown>;
  const rawLimitsSchemaMode = rawLimits['schemaMode'];
  if (
    rawLimitsSchemaMode !== undefined &&
    rawLimitsSchemaMode !== 'flex' &&
    rawLimitsSchemaMode !== 'strict'
  ) {
    throw new ConfigurationError(
      `Invalid limits.schemaMode: ${JSON.stringify(rawLimitsSchemaMode)}.`
    );
  }

  return {
    version: SETTINGS_VERSION,
    desiredMode,
    memory: {
      mode: memMode,
      ...(userCapMb !== undefined ? { userCapMb } : {}),
    },
    cache: {
      freshnessPolicy,
      ttlMs: asPositiveInt(rawCache['ttlMs'], defaults.cache.ttlMs, 'cache.ttlMs', 0),
    },
    sync: {
      fetchIntervalMs: asPositiveInt(
        rawSync['fetchIntervalMs'],
        defaults.sync.fetchIntervalMs,
        'sync.fetchIntervalMs',
        1_000
      ),
    },
    rateLimit: {
      maxConcurrent: asPositiveInt(
        rawRate['maxConcurrent'],
        defaults.rateLimit.maxConcurrent,
        'rateLimit.maxConcurrent',
        1
      ),
      writePacingMs: asPositiveInt(
        rawRate['writePacingMs'],
        defaults.rateLimit.writePacingMs,
        'rateLimit.writePacingMs',
        0
      ),
    },
    limits: {
      maxDocumentBytes: asPositiveInt(
        rawLimits['maxDocumentBytes'],
        defaults.limits.maxDocumentBytes,
        'limits.maxDocumentBytes',
        1024
      ),
      maxNestingDepth: asPositiveInt(
        rawLimits['maxNestingDepth'],
        defaults.limits.maxNestingDepth,
        'limits.maxNestingDepth',
        1
      ),
      defaultListLimit: asPositiveInt(
        rawLimits['defaultListLimit'],
        defaults.limits.defaultListLimit,
        'limits.defaultListLimit',
        1
      ),
      maxListLimit: asPositiveInt(
        rawLimits['maxListLimit'],
        defaults.limits.maxListLimit,
        'limits.maxListLimit',
        1
      ),
      requireIfMatch:
        typeof rawLimits['requireIfMatch'] === 'boolean'
          ? rawLimits['requireIfMatch']
          : defaults.limits.requireIfMatch,
      ...(rawLimitsSchemaMode === 'flex' || rawLimitsSchemaMode === 'strict'
        ? { schemaMode: rawLimitsSchemaMode }
        : {}),
      maxCascadeDocs: asPositiveInt(
        rawLimits['maxCascadeDocs'],
        defaults.limits.maxCascadeDocs ?? 50,
        'limits.maxCascadeDocs',
        1
      ),
      maxCascadeDepth: asPositiveInt(
        rawLimits['maxCascadeDepth'],
        defaults.limits.maxCascadeDepth ?? 3,
        'limits.maxCascadeDepth',
        1
      ),
      maxPopulateIds: asPositiveInt(
        rawLimits['maxPopulateIds'],
        defaults.limits.maxPopulateIds ?? 50,
        'limits.maxPopulateIds',
        1
      ),
      maxScanDocs: asPositiveInt(
        rawLimits['maxScanDocs'],
        defaults.limits.maxScanDocs ?? 500,
        'limits.maxScanDocs',
        1
      ),
      maxApiCallsPerQuery: asPositiveInt(
        rawLimits['maxApiCallsPerQuery'],
        defaults.limits.maxApiCallsPerQuery ?? 100,
        'limits.maxApiCallsPerQuery',
        1
      ),
      maxBulkMutationDocs: asPositiveInt(
        rawLimits['maxBulkMutationDocs'],
        defaults.limits.maxBulkMutationDocs ?? 50,
        'limits.maxBulkMutationDocs',
        1
      ),
    },
    timeouts: {
      requestTimeoutMs: asPositiveInt(
        rawTimeouts['requestTimeoutMs'],
        defaults.timeouts.requestTimeoutMs,
        'timeouts.requestTimeoutMs',
        500
      ),
      lockWaitTimeoutMs: asPositiveInt(
        rawTimeouts['lockWaitTimeoutMs'],
        defaults.timeouts.lockWaitTimeoutMs,
        'timeouts.lockWaitTimeoutMs',
        100
      ),
      shutdownGraceMs: asPositiveInt(
        rawTimeouts['shutdownGraceMs'],
        defaults.timeouts.shutdownGraceMs,
        'timeouts.shutdownGraceMs',
        1_000
      ),
    },
  };
}

const VALID_DB_ACTION_SET = new Set<string>(DB_ACTIONS);

/**
 * Validates and normalizes `.gitdb/auth.json` across v1 and v2 (DB users + custom roles) formats.
 */
export function validateRepoAuth(raw: unknown): RepoAuthFile {
  let clean: Record<string, unknown>;
  try {
    clean = sanitizePayload(raw);
  } catch (err) {
    throw new ConfigurationError('Invalid .gitdb/auth.json payload.', undefined, err);
  }

  const version = clean['version'];
  if (version !== 1 && version !== 2) {
    throw new ConfigurationError(`Unsupported .gitdb/auth.json version: ${String(version)}.`);
  }

  const rawAdmin = clean['admin'];
  if (typeof rawAdmin !== 'object' || rawAdmin === null || Array.isArray(rawAdmin)) {
    throw new ConfigurationError('.gitdb/auth.json admin section must be an object.');
  }
  const adminObj = rawAdmin as Record<string, unknown>;
  if (
    typeof adminObj['username'] !== 'string' ||
    !adminObj['username'] ||
    typeof adminObj['passwordHash'] !== 'string' ||
    !adminObj['passwordHash']
  ) {
    throw new ConfigurationError('.gitdb/auth.json admin credentials are invalid.');
  }

  const rawKeys = clean['apiKeys'];
  if (!Array.isArray(rawKeys)) {
    throw new ConfigurationError('.gitdb/auth.json apiKeys must be an array.');
  }
  const apiKeys: RepoApiKeyRecord[] = rawKeys.map((entry, idx) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new ConfigurationError(`.gitdb/auth.json apiKeys[${idx}] must be an object.`);
    }
    const rec = entry as Record<string, unknown>;
    if (
      typeof rec['id'] !== 'string' ||
      typeof rec['name'] !== 'string' ||
      typeof rec['prefix'] !== 'string' ||
      typeof rec['hash'] !== 'string' ||
      !Array.isArray(rec['scopes'])
    ) {
      throw new ConfigurationError(`.gitdb/auth.json apiKeys[${idx}] is malformed.`);
    }
    return {
      id: rec['id'],
      name: rec['name'],
      prefix: rec['prefix'],
      hash: rec['hash'],
      scopes: rec['scopes'].filter((s): s is string => typeof s === 'string'),
      ...(Array.isArray(rec['databases'])
        ? { databases: rec['databases'].filter((d): d is string => typeof d === 'string') }
        : {}),
      ...(Array.isArray(rec['collections'])
        ? { collections: rec['collections'].filter((c): c is string => typeof c === 'string') }
        : {}),
      createdAt:
        typeof rec['createdAt'] === 'string' ? rec['createdAt'] : new Date(0).toISOString(),
      ...(typeof rec['revokedAt'] === 'string' ? { revokedAt: rec['revokedAt'] } : {}),
      ...(typeof rec['expiresAt'] === 'string' ? { expiresAt: rec['expiresAt'] } : {}),
    };
  });

  let dbUsers: DbUserRecord[] | undefined;
  if (clean['dbUsers'] !== undefined) {
    if (!Array.isArray(clean['dbUsers'])) {
      throw new ConfigurationError('.gitdb/auth.json dbUsers must be an array.');
    }
    dbUsers = clean['dbUsers'].map((entry, idx) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        throw new ConfigurationError(`.gitdb/auth.json dbUsers[${idx}] must be an object.`);
      }
      const rec = entry as Record<string, unknown>;
      if (
        typeof rec['id'] !== 'string' ||
        !rec['id'] ||
        typeof rec['username'] !== 'string' ||
        !rec['username'] ||
        typeof rec['authDatabase'] !== 'string' ||
        !rec['authDatabase'] ||
        typeof rec['passwordHash'] !== 'string' ||
        !rec['passwordHash'] ||
        !Array.isArray(rec['roles'])
      ) {
        throw new ConfigurationError(`.gitdb/auth.json dbUsers[${idx}] is malformed.`);
      }
      const roles: DbRoleAssignment[] = rec['roles'].map((r, rIdx) => {
        if (typeof r !== 'object' || r === null || Array.isArray(r)) {
          throw new ConfigurationError(
            `.gitdb/auth.json dbUsers[${idx}].roles[${rIdx}] must be an object.`
          );
        }
        const roleObj = r as Record<string, unknown>;
        if (typeof roleObj['role'] !== 'string' || typeof roleObj['db'] !== 'string') {
          throw new ConfigurationError(
            `.gitdb/auth.json dbUsers[${idx}].roles[${rIdx}] requires string "role" and "db".`
          );
        }
        return { role: roleObj['role'], db: roleObj['db'] };
      });
      return {
        id: rec['id'],
        username: rec['username'],
        authDatabase: rec['authDatabase'],
        passwordHash: rec['passwordHash'],
        roles,
        ...(typeof rec['disabled'] === 'boolean' ? { disabled: rec['disabled'] } : {}),
        createdAt:
          typeof rec['createdAt'] === 'string' ? rec['createdAt'] : new Date(0).toISOString(),
        updatedAt:
          typeof rec['updatedAt'] === 'string' ? rec['updatedAt'] : new Date(0).toISOString(),
      };
    });
  }

  let customRoles: CustomRoleRecord[] | undefined;
  if (clean['customRoles'] !== undefined) {
    if (!Array.isArray(clean['customRoles'])) {
      throw new ConfigurationError('.gitdb/auth.json customRoles must be an array.');
    }
    customRoles = clean['customRoles'].map((entry, idx) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        throw new ConfigurationError(`.gitdb/auth.json customRoles[${idx}] must be an object.`);
      }
      const rec = entry as Record<string, unknown>;
      if (
        typeof rec['role'] !== 'string' ||
        !rec['role'] ||
        typeof rec['db'] !== 'string' ||
        !rec['db'] ||
        !Array.isArray(rec['privileges'])
      ) {
        throw new ConfigurationError(`.gitdb/auth.json customRoles[${idx}] is malformed.`);
      }
      const privileges: DbPrivilege[] = rec['privileges'].map((p, pIdx) => {
        if (typeof p !== 'object' || p === null || Array.isArray(p)) {
          throw new ConfigurationError(
            `.gitdb/auth.json customRoles[${idx}].privileges[${pIdx}] must be an object.`
          );
        }
        const pObj = p as Record<string, unknown>;
        const rawRes = pObj['resource'];
        if (typeof rawRes !== 'object' || rawRes === null || Array.isArray(rawRes)) {
          throw new ConfigurationError(
            `.gitdb/auth.json customRoles[${idx}].privileges[${pIdx}].resource must be an object.`
          );
        }
        const resObj = rawRes as Record<string, unknown>;
        if (typeof resObj['db'] !== 'string' || !resObj['db']) {
          throw new ConfigurationError(
            `.gitdb/auth.json customRoles[${idx}].privileges[${pIdx}].resource.db is required.`
          );
        }
        if (!Array.isArray(pObj['actions'])) {
          throw new ConfigurationError(
            `.gitdb/auth.json customRoles[${idx}].privileges[${pIdx}].actions must be an array.`
          );
        }
        const actions = pObj['actions'].map((a) => {
          if (typeof a !== 'string' || !VALID_DB_ACTION_SET.has(a)) {
            throw new ConfigurationError(
              `Invalid DbAction "${String(a)}" in .gitdb/auth.json customRoles[${idx}].`
            );
          }
          return a as DbAction;
        });
        return {
          resource: {
            db: resObj['db'],
            ...(typeof resObj['collection'] === 'string'
              ? { collection: resObj['collection'] }
              : {}),
          },
          actions,
        };
      });

      const inheritedRaw = Array.isArray(rec['inheritedRoles']) ? rec['inheritedRoles'] : [];
      const inheritedRoles: DbRoleAssignment[] = inheritedRaw.map((r, rIdx) => {
        if (typeof r !== 'object' || r === null || Array.isArray(r)) {
          throw new ConfigurationError(
            `.gitdb/auth.json customRoles[${idx}].inheritedRoles[${rIdx}] must be an object.`
          );
        }
        const rObj = r as Record<string, unknown>;
        if (typeof rObj['role'] !== 'string' || typeof rObj['db'] !== 'string') {
          throw new ConfigurationError(
            `.gitdb/auth.json customRoles[${idx}].inheritedRoles[${rIdx}] requires string "role" and "db".`
          );
        }
        return { role: rObj['role'], db: rObj['db'] };
      });

      return {
        role: rec['role'],
        db: rec['db'],
        privileges,
        inheritedRoles,
        createdAt:
          typeof rec['createdAt'] === 'string' ? rec['createdAt'] : new Date(0).toISOString(),
        updatedAt:
          typeof rec['updatedAt'] === 'string' ? rec['updatedAt'] : new Date(0).toISOString(),
      };
    });
  }

  return {
    version,
    admin: {
      username: adminObj['username'],
      passwordHash: adminObj['passwordHash'],
      updatedAt:
        typeof adminObj['updatedAt'] === 'string'
          ? adminObj['updatedAt']
          : new Date(0).toISOString(),
    },
    apiKeys,
    ...(dbUsers !== undefined ? { dbUsers } : {}),
    ...(customRoles !== undefined ? { customRoles } : {}),
  };
}
