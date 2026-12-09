import {
  AUTH_FILE_VERSION,
  ConfigurationError,
  ConflictError,
  createDefaultRepoConfig,
  createDefaultRepoDatabases,
  createDefaultRepoSettings,
  DocumentLRU,
  GitDBEngine,
  IdempotencyManager,
  InFlightDeduplicator,
  KeyedAsyncLockManager,
  LocalGitSyncCoordinator,
  MemoryPlanner,
  MemoryWatchdog,
  NotFoundError,
  OperationScheduler,
  PreconditionFailedError,
  RateLimitTracker,
  redactSensitiveStrings,
  RepoCommitCoordinator,
  RepositoryStateTracker,
  runLocalGitPreflight,
  SchemaRegistry,
  ScopedDocumentCache,
  ServiceUnavailableError,
  StorageModeStateMachine,
  ValidationError,
  type EngineLifecycleState,
  type IpAllowRule,
  type IpRuleScope,
  type LocalGitPreflightReport,
  type LocalGitSyncStatus,
  type MemoryPlanSnapshot,
  type MemoryProfileMode,
  type MemoryWatchdogSnapshot,
  type NetworkAclMode,
  type CustomRoleRecord,
  type ProbeEnv,
  type RepoApiKeyRecord,
  type RepoAuthFile,
  type RepoConfigFile,
  type RepoDatabasesFile,
  type RepoNetworkSecurityFile,
  type RepoSettingsFile,
  type RepositorySummary,
  type SchemaGovernanceMode,
  type StorageMode,
  type StorageProvider,
  type StorageTransitionJob,
  type TreeInspectionProvider,
} from '@gitdb/core';
import { GitHubRestClient, GitHubStorageProvider } from '@gitdb/provider-github';
import {
  GitCliRunner,
  LocalGitStorageProvider,
  validateGitHubCloneUrl,
} from '@gitdb/provider-local-git';
import {
  COLLECTION_NAME_REGEX,
  DATABASE_NAME_REGEX,
  databaseCollectionsRoot,
  DEFAULT_DATABASE_NAME,
  DEFAULT_DATABASES_ROOT,
  RESERVED_COLLECTION_NAMES,
  RESERVED_DATABASE_NAMES,
  Schema,
  validateCollectionName,
  validateDatabaseName,
} from '@gitdb/schema';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ApiKeyService, type CreateApiKeyInput } from './auth/api-keys.js';
import { parseEncryptionKey } from './auth/crypto.js';
import { NetworkAclService, parseAndValidateCidr } from './auth/network-acl.js';
import {
  RbacEngine,
  type CreateDbUserInput,
  type DbUserPublicView,
  type IssuedDbUserToken,
  type UpdateDbUserInput,
  type UpsertCustomRoleInput,
} from './auth/rbac.js';
import { AdminAuthService } from './auth/session.js';
import { randomBytes } from 'node:crypto';
import { PatStore } from './config/pat-store.js';
import { RepoHydrator, type HydratedRepositoryState } from './config/repo-hydrator.js';

export interface GitDBRuntimeOptions {
  envPat?: string | undefined;
  envOwner?: string | undefined;
  envRepo?: string | undefined;
  envBranch?: string | undefined;
  encryptionKeyRaw?: string | undefined;
  envAdminPasswordHash?: string | undefined;
  bootstrapToken?: string | undefined;
  dataDir?: string | undefined;
  apiBaseUrl?: string | undefined;
  allowInsecureLocalhostTest?: boolean | undefined;
  documentCacheBytes?: number | undefined;
  metadataIndexBytes?: number | undefined;
  apiRateLimitPerMinute?: number | undefined;
  memoryMode?: MemoryProfileMode | undefined;
  memoryCapMb?: number | undefined;
  probeEnv?: Partial<ProbeEnv> | undefined;
  enableWatchdog?: boolean | undefined;
  disableIpAllowlist?: boolean | undefined;
  localGitCloneUrlOverrideForTests?: string | undefined;
  fetchFn?: typeof fetch | undefined;
  onBootstrapTokenGenerated?: ((token: string) => void) | undefined;
}

export interface RedactedLogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface ConnectRepositoryOptions {
  pat?: string | undefined;
  owner: string;
  repo: string;
  branch?: string | undefined;
  createPrivateRepo?: boolean | undefined;
  initialAdmin?: { username: string; password: string } | undefined;
}

/**
 * Parses `GITDB_GITHUB_OWNER` and `GITDB_GITHUB_REPO` from either split variables,
 * `owner/repo` shorthand, or a full `https://github.com/owner/repo` URL.
 */
export function resolveEnvRepository(
  rawOwner?: string,
  rawRepo?: string
): { owner?: string; repo?: string } {
  let owner = rawOwner?.trim() || undefined;
  let repo = rawRepo?.trim() || undefined;
  if (repo) {
    const ghUrlMatch = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(repo);
    if (ghUrlMatch) {
      owner = owner ?? ghUrlMatch[1];
      repo = ghUrlMatch[2];
    } else if (repo.includes('/')) {
      const parts = repo
        .replace(/\.git$/i, '')
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length >= 2) {
        owner = owner ?? parts[0];
        repo = parts[1];
      }
    }
  }
  return {
    ...(owner ? { owner } : {}),
    ...(repo ? { repo } : {}),
  };
}

export interface CollectionSummaryItem {
  name: string;
  hasSchema: boolean;
}

export interface DatabaseSummaryItem {
  name: string;
  createdAt: string | null;
  legacyRootLayout: boolean;
  schemaMode: SchemaGovernanceMode;
}

export interface ReadinessSummary {
  lifecycleState: EngineLifecycleState;
  mode: 'github-api' | 'local-git';
  hasPat: boolean;
  hasRepo: boolean;
  repository: string | null;
  branch: string | null;
  reason?: string | undefined;
}

/**
 * Central application runtime wiring server auth, PAT management, private-repo hydration,
 * scheduler, bounded caches, change tracking, and `GitDBEngine`.
 */
export class GitDBServerRuntime {
  public readonly patStore: PatStore;
  public readonly adminAuth: AdminAuthService;
  public readonly apiKeys = new ApiKeyService();
  public readonly rbac = new RbacEngine();
  public readonly networkAcl: NetworkAclService;
  public readonly schemas = new SchemaRegistry();
  public readonly locks = new KeyedAsyncLockManager();
  public readonly coordinator = new RepoCommitCoordinator();
  public readonly lru: DocumentLRU;
  public readonly cache: ScopedDocumentCache;
  public readonly idempotency: IdempotencyManager;
  public readonly dedup = new InFlightDeduplicator();
  public readonly rateTracker = new RateLimitTracker();
  public readonly scheduler: OperationScheduler;
  public readonly hydrator = new RepoHydrator();
  public readonly memoryPlanner: MemoryPlanner;
  public readonly memoryWatchdog: MemoryWatchdog;
  public readonly gitRunner: GitCliRunner;

  private readonly maxLogEntries = 200;
  private readonly logEntries: RedactedLogEntry[] = [];
  private readonly enableWatchdog: boolean;
  private readonly dataDir?: string | undefined;
  private readonly localGitCloneUrlOverrideForTests?: string | undefined;
  private readonly encryptionKey?: Buffer | undefined;
  private readonly apiBaseUrl?: string | undefined;
  private readonly allowInsecureLocalhostTest: boolean;
  private readonly metadataIndexBytes: number;
  private readonly fetchFn?: typeof fetch | undefined;
  private readonly envOwner?: string | undefined;
  private readonly envRepo?: string | undefined;
  private readonly envBranch?: string | undefined;

  private lifecycleState: EngineLifecycleState = 'booting';
  private lifecycleReason?: string | undefined;
  private repoConfig: RepoConfigFile = createDefaultRepoConfig();
  private settings: RepoSettingsFile = createDefaultRepoSettings();
  private databases: RepoDatabasesFile = createDefaultRepoDatabases(true);
  private rawProvider?: GitHubStorageProvider | undefined;
  private localGitProvider?: LocalGitStorageProvider | undefined;
  private syncCoordinator?: LocalGitSyncCoordinator | undefined;
  private modeStateMachine?: StorageModeStateMachine | undefined;
  private tracker?: RepositoryStateTracker | undefined;
  private engine?: GitDBEngine | undefined;
  private connectedRepo?: RepositorySummary | undefined;
  private connectedBranch?: string | undefined;

  constructor(options: GitDBRuntimeOptions = {}) {
    this.dataDir = options.dataDir?.trim() || undefined;
    this.localGitCloneUrlOverrideForTests = options.localGitCloneUrlOverrideForTests;
    this.encryptionKey = options.encryptionKeyRaw
      ? parseEncryptionKey(options.encryptionKeyRaw)
      : undefined;
    this.apiBaseUrl = options.apiBaseUrl;
    this.allowInsecureLocalhostTest = Boolean(options.allowInsecureLocalhostTest);
    this.metadataIndexBytes = options.metadataIndexBytes ?? 8 * 1024 * 1024;
    this.fetchFn = options.fetchFn;
    const resolvedEnvRepo = resolveEnvRepository(options.envOwner, options.envRepo);
    this.envOwner = resolvedEnvRepo.owner;
    this.envRepo = resolvedEnvRepo.repo;
    this.envBranch = options.envBranch?.trim() || undefined;

    this.patStore = new PatStore({
      envPat: options.envPat,
      dataDir: options.dataDir,
      encryptionKey: this.encryptionKey,
    });

    this.adminAuth = new AdminAuthService({
      envAdminPasswordHash: options.envAdminPasswordHash,
      bootstrapToken: options.bootstrapToken,
      onBootstrapTokenGenerated: options.onBootstrapTokenGenerated,
    });

    this.lru = new DocumentLRU(options.documentCacheBytes ?? 128 * 1024 * 1024);
    this.cache = new ScopedDocumentCache({
      lru: this.lru,
      scopeKey: 'uninitialized',
      freshnessPolicy: this.settings.cache.freshnessPolicy,
      ttlMs: this.settings.cache.ttlMs,
    });
    this.idempotency = new IdempotencyManager({
      persistFilePath: this.dataDir ? join(this.dataDir, 'idempotency.json') : undefined,
    });

    this.scheduler = new OperationScheduler({
      tracker: this.rateTracker,
      maxConcurrent: this.settings.rateLimit.maxConcurrent,
      writePacingMs: this.settings.rateLimit.writePacingMs,
    });
    this.networkAcl = new NetworkAclService({
      bypassDisabledByEnv:
        options.disableIpAllowlist ?? process.env['GITDB_DISABLE_IP_ALLOWLIST'] === '1',
    });
    if (this.networkAcl.isBypassActive()) {
      this.recordLog(
        'warn',
        'SECURITY WARNING: IP allowlist enforcement is bypassed via GITDB_DISABLE_IP_ALLOWLIST=1.'
      );
    }

    this.enableWatchdog = options.enableWatchdog ?? false;
    this.memoryPlanner = new MemoryPlanner({
      mode: options.memoryMode ?? 'constrained',
      userCapMb: options.memoryCapMb,
      desiredMode: this.settings.desiredMode,
      probeEnv: options.probeEnv,
    });
    this.memoryWatchdog = new MemoryWatchdog({
      planner: this.memoryPlanner,
      documentLru: this.lru,
      onPressureTransition: (prev, next, snap) => {
        this.recordLog(
          next === 'normal' ? 'info' : 'warn',
          `Memory pressure transition ${prev} -> ${next} (rss=${snap.selfRssMb}MB / ceiling=${snap.effectiveCeilingMb}MB)`
        );
      },
    });
    this.gitRunner = new GitCliRunner({
      memoryPlanner: this.memoryPlanner,
      watchdog: this.memoryWatchdog,
    });
  }

  public recordLog(level: RedactedLogEntry['level'], rawMessage: string): void {
    const safeMessage = redactSensitiveStrings(rawMessage, this.getExtraSecretsForRedaction());
    this.logEntries.push({
      ts: new Date().toISOString(),
      level,
      message: safeMessage,
    });
    if (this.logEntries.length > this.maxLogEntries) {
      this.logEntries.shift();
    }
  }

  public getLogs(): readonly RedactedLogEntry[] {
    return [...this.logEntries];
  }

  public startBackgroundTasks(): void {
    if (this.enableWatchdog) {
      this.memoryWatchdog.start(1500);
    }
  }

  public stopBackgroundTasks(): void {
    this.memoryWatchdog.stop();
    this.syncCoordinator?.stopPeriodicSync();
  }

  public getSyncCoordinator(): LocalGitSyncCoordinator | undefined {
    return this.syncCoordinator;
  }

  public getModeStateMachine(): StorageModeStateMachine | undefined {
    return this.modeStateMachine;
  }

  public getActiveStorageMode(): StorageMode {
    return this.modeStateMachine?.getState().activeMode ?? 'github-api';
  }

  public async getMemoryStatus(): Promise<{
    plan: MemoryPlanSnapshot;
    watchdog: MemoryWatchdogSnapshot;
  }> {
    const watchdog = await this.memoryWatchdog.evaluateNow();
    return {
      plan: watchdog.plan,
      watchdog,
    };
  }

  public getLifecycleState(): EngineLifecycleState {
    return this.lifecycleState;
  }

  public getSettings(): RepoSettingsFile {
    return this.settings;
  }

  public getRepoConfig(): RepoConfigFile {
    return this.repoConfig;
  }

  public getEngine(): GitDBEngine | undefined {
    return this.engine;
  }

  public getTracker(): RepositoryStateTracker | undefined {
    return this.tracker;
  }

  public getExtraSecretsForRedaction(): string[] {
    const secrets: string[] = [];
    const pat = this.patStore.getPat();
    if (pat) secrets.push(pat);
    if (this.encryptionKey) secrets.push(this.encryptionKey.toString('hex'));
    return secrets;
  }

  public getReadinessSummary(): ReadinessSummary {
    return {
      lifecycleState: this.lifecycleState,
      mode: this.getActiveStorageMode(),
      hasPat: this.patStore.hasPat(),
      hasRepo: Boolean(this.connectedRepo),
      repository: this.connectedRepo?.fullName ?? null,
      branch: this.connectedBranch ?? null,
      ...(this.lifecycleReason ? { reason: this.lifecycleReason } : {}),
    };
  }

  public requireEngine(): GitDBEngine {
    if (this.lifecycleState !== 'ready' || !this.engine) {
      throw new ServiceUnavailableError(
        this.lifecycleReason ?? `Server is not ready (${this.lifecycleState}).`,
        5
      );
    }
    return this.engine;
  }

  public async initializeFromEnvironment(): Promise<void> {
    await this.patStore.initializeFromHostCache();

    if (!this.patStore.hasPat()) {
      this.lifecycleState = 'awaiting-github-setup';
      this.lifecycleReason = 'GitHub PAT is not configured; complete setup in Admin UI.';
      return;
    }

    if (this.envOwner && this.envRepo) {
      await this.connectAndHydrateRepository({
        owner: this.envOwner,
        repo: this.envRepo,
        branch: this.envBranch,
      });
      return;
    }

    this.lifecycleState = 'awaiting-github-setup';
    this.lifecycleReason = 'Target private GitHub repository is not yet selected.';
  }

  private createGitHubClient(pat: string): GitHubRestClient {
    return new GitHubRestClient({
      pat,
      apiBaseUrl: this.apiBaseUrl,
      allowInsecureLocalhostTest: this.allowInsecureLocalhostTest,
      requestTimeoutMs: this.settings.timeouts.requestTimeoutMs,
      fetchFn: this.fetchFn,
      onRateTelemetry: (telemetry) => this.rateTracker.record(telemetry),
      scheduleRequest: (meta, fn) => {
        const isWrite = meta.method !== 'GET';
        return this.scheduler.schedule(fn, {
          priority: isWrite ? 'interactive-write' : 'interactive-read',
          retryableRead: !isWrite,
          deadlineMs: this.settings.timeouts.requestTimeoutMs,
          signal: meta.signal,
        });
      },
    });
  }

  public async connectAndHydrateRepository(
    input: ConnectRepositoryOptions
  ): Promise<HydratedRepositoryState> {
    if (input.pat && input.pat.trim().length > 0 && !this.patStore.isEnvLocked()) {
      await this.patStore.setRuntimePat(input.pat);
    }

    const pat = this.patStore.getPat();
    if (!pat) {
      throw new ConfigurationError('GitHub PAT is required to connect to a repository.');
    }

    const client = this.createGitHubClient(pat);
    let targetOwner = input.owner.trim();
    let targetRepo = input.repo.trim();

    if (input.createPrivateRepo) {
      const bootstrapProvider = new GitHubStorageProvider({
        owner: targetOwner || 'placeholder',
        repo: targetRepo,
        branch: input.branch?.trim() || 'main',
        client,
      });
      if (!targetOwner) {
        targetOwner = (await bootstrapProvider.getAuthenticatedUser()).login;
      }
      const created = await bootstrapProvider.createPrivateRepository({
        owner: targetOwner,
        name: targetRepo,
        private: true,
        autoInit: true,
      });
      targetOwner = created.owner;
      targetRepo = created.name;
    }

    // Resolve repository metadata first to learn default branch if omitted.
    const probeProvider = new GitHubStorageProvider({
      owner: targetOwner,
      repo: targetRepo,
      branch: input.branch?.trim() || 'main',
      client,
    });
    const repoSummary = await probeProvider.getRepositoryMetadata(targetOwner, targetRepo);
    const activeBranch = input.branch?.trim() || repoSummary.defaultBranch;

    const provider = new GitHubStorageProvider({
      owner: repoSummary.owner,
      repo: repoSummary.name,
      branch: activeBranch,
      client,
    });

    if (input.createPrivateRepo) {
      // GitHub initializes the default branch commit slightly asynchronously after auto_init=true.
      for (let attempt = 0; attempt < 12; attempt++) {
        try {
          await provider.getRepositoryHead();
          break;
        } catch {
          if (attempt === 11) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
      }
    }

    const initialAdminAuth = input.initialAdmin
      ? await this.adminAuth.createInitialAdminRecord(
          input.initialAdmin.username,
          input.initialAdmin.password
        )
      : undefined;

    const hydrated = await this.hydrator.connectAndHydrate({
      owner: repoSummary.owner,
      repo: repoSummary.name,
      branch: activeBranch,
      provider,
      coordinator: this.coordinator,
      schemas: this.schemas,
      encryptionKey: this.encryptionKey,
      initialAdminAuth,
    });

    this.repoConfig = hydrated.repoConfig;
    this.settings = hydrated.settings;
    this.databases = hydrated.databases;
    this.connectedRepo = hydrated.repository;
    this.connectedBranch = hydrated.branch;
    this.rawProvider = provider;

    // Apply hydrated auth, secrets, and policies.
    if (hydrated.secrets.sessionSecret) {
      this.adminAuth.setSessionSecret(hydrated.secrets.sessionSecret);
      this.rbac.setSigningSecret(hydrated.secrets.sessionSecret);
    }
    this.adminAuth.hydrateAuthFile(hydrated.auth);
    this.apiKeys.hydrate(hydrated.auth?.apiKeys ?? []);
    this.rbac.hydrate(hydrated.auth);
    this.networkAcl.hydrate(hydrated.networkSecurity);

    this.cache.invalidateScope();
    this.cache.setScope(`${hydrated.repository.fullName}:${hydrated.branch}`);
    this.cache.updatePolicy(hydrated.settings.cache.freshnessPolicy, hydrated.settings.cache.ttlMs);
    this.scheduler.updateLimits({
      maxConcurrent: hydrated.settings.rateLimit.maxConcurrent,
      writePacingMs: hydrated.settings.rateLimit.writePacingMs,
    });

    this.tracker = new RepositoryStateTracker({
      provider,
      cache: this.cache,
      maxMetadataBytes: this.metadataIndexBytes,
      onControlPlaneChanges: async (changedPaths) => {
        await this.applyControlPlaneReload(changedPaths);
      },
    });

    const observedProvider: StorageProvider = this.tracker.wrapStorageProvider(provider);

    this.engine = new GitDBEngine({
      provider: observedProvider,
      controlProvider: provider,
      repoConfig: this.repoConfig,
      settings: this.settings,
      databases: this.databases,
      schemas: this.schemas,
      locks: this.locks,
      coordinator: this.coordinator,
      cache: this.cache,
      idempotency: this.idempotency,
      hooks: {
        dedupeRead: (key, fn, signal) => this.dedup.run(key, () => fn(), signal),
        getObservedCommitSha: () => this.tracker?.getStats().observedCommitSha,
        onRemoteHeadChanged: async (_sha, signal) => {
          await this.tracker?.reconcileWithRemote(signal);
        },
      },
    });

    this.lifecycleState = 'ready';
    this.lifecycleReason = undefined;
    this.memoryPlanner.configure({
      mode: this.settings.memory.mode,
      userCapMb: this.settings.memory.userCapMb,
      desiredMode: this.settings.desiredMode,
    });
    this.memoryWatchdog.setTracker(this.tracker);
    await this.memoryWatchdog.evaluateNow();
    this.setupModeStateMachine(hydrated.repository, hydrated.branch, provider);

    if (this.settings.desiredMode === 'local-git') {
      const existingCloneDir = this.dataDir ? join(this.dataDir, 'local-git-repo') : undefined;
      if (existingCloneDir && existsSync(join(existingCloneDir, '.gitdb', 'config.json'))) {
        try {
          const check = await this.runLocalGitPreflight();
          if (check.eligible) {
            await this.activateLocalGitInstance(existingCloneDir);
            this.modeStateMachine?.markInitialLocalGitReady();
          } else {
            this.recordLog(
              'warn',
              'desiredMode is local-git but preflight failed; staying on github-api.'
            );
          }
        } catch (err) {
          this.recordLog(
            'warn',
            `Boot-time local-git fallback to github-api: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      } else {
        this.recordLog(
          'warn',
          'desiredMode is local-git but local workspace clone was absent (ephemeral storage?); running in github-api mode.'
        );
      }
    }

    this.startBackgroundTasks();
    this.recordLog(
      'info',
      `Connected and hydrated private repository ${hydrated.repository.fullName} (branch=${hydrated.branch})`
    );
    return hydrated;
  }

  private getCloneTargetUrl(): { url: string; allowFile: boolean } {
    if (this.localGitCloneUrlOverrideForTests) {
      return { url: this.localGitCloneUrlOverrideForTests, allowFile: true };
    }
    if (!this.connectedRepo) {
      throw new ConfigurationError('Target repository is not connected.');
    }
    const validated = validateGitHubCloneUrl(
      `https://github.com/${this.connectedRepo.owner}/${this.connectedRepo.name}.git`
    );
    return { url: validated.url, allowFile: false };
  }

  private setupModeStateMachine(
    repoSummary: RepositorySummary,
    branch: string,
    githubProvider: GitHubStorageProvider
  ): void {
    const workspaceRoot = this.dataDir ?? join(process.cwd(), '.gitdb-tmp-disabled');

    this.modeStateMachine = new StorageModeStateMachine({
      dataDir: workspaceRoot,
      coordinator: this.coordinator,
      runPreflight: () => this.runLocalGitPreflight(),
      cloneToTempDir: async (tempDir) => {
        const target = this.getCloneTargetUrl();
        await this.gitRunner.exec(['clone', '--branch', branch, target.url, tempDir], {
          pat: this.patStore.getPat(),
          includePackMemoryFlags: true,
          allowLocalFileProtocol: target.allowFile,
        });
      },
      validateCloneDir: async (cloneDir) => {
        if (!existsSync(join(cloneDir, '.gitdb', 'config.json'))) {
          throw new ConfigurationError('Cloned repository is missing .gitdb/config.json.');
        }
        await this.gitRunner.exec(['-C', cloneDir, 'rev-parse', 'HEAD'], {
          allowLocalFileProtocol: Boolean(this.localGitCloneUrlOverrideForTests),
        });
      },
      reconcileCloneHead: async (cloneDir) => {
        await this.gitRunner.exec(['-C', cloneDir, 'fetch', 'origin', branch], {
          pat: this.patStore.getPat(),
          includePackMemoryFlags: true,
          allowLocalFileProtocol: Boolean(this.localGitCloneUrlOverrideForTests),
        });
        await this.gitRunner.exec(
          ['-C', cloneDir, 'merge', '--ff-only', `refs/remotes/origin/${branch}`],
          { allowLocalFileProtocol: Boolean(this.localGitCloneUrlOverrideForTests) }
        );
      },
      onActivateLocalGit: async (activeCloneDir) => {
        await this.activateLocalGitInstance(activeCloneDir);
        if (this.settings.desiredMode !== 'local-git') {
          this.settings = { ...this.settings, desiredMode: 'local-git' };
          await this.hydrator.saveSettings(this.settings, { alreadyLockedByCoordinator: true });
        }
      },
      onEnsureCleanBeforeDeactivate: async () => {
        if (this.syncCoordinator) {
          await this.syncCoordinator.drainAndFinalPush(15_000);
        }
      },
      onActivateGitHubApi: async (lockedByCoordinator = false) => {
        this.syncCoordinator?.stopPeriodicSync();
        this.syncCoordinator = undefined;
        this.localGitProvider = undefined;
        this.hydrator.setProvider(githubProvider);

        this.tracker = new RepositoryStateTracker({
          provider: githubProvider,
          cache: this.cache,
          maxMetadataBytes: this.metadataIndexBytes,
          onControlPlaneChanges: async (changedPaths) => {
            await this.applyControlPlaneReload(changedPaths);
          },
        });
        this.engine?.setProvider(this.tracker.wrapStorageProvider(githubProvider), githubProvider);
        this.memoryPlanner.configure({
          mode: this.settings.memory.mode,
          userCapMb: this.settings.memory.userCapMb,
          desiredMode: 'github-api',
        });
        this.memoryWatchdog.setTracker(this.tracker);
        await this.memoryWatchdog.evaluateNow();

        if (this.settings.desiredMode !== 'github-api') {
          this.settings = { ...this.settings, desiredMode: 'github-api' };
          await this.hydrator.saveSettings(this.settings, {
            alreadyLockedByCoordinator: lockedByCoordinator,
          });
        }
      },
    });
    void repoSummary;
  }

  private async activateLocalGitInstance(activeCloneDir: string): Promise<void> {
    if (!this.connectedRepo || !this.connectedBranch) {
      throw new ConfigurationError('Cannot activate local-git before repository hydration.');
    }

    const localProvider = new LocalGitStorageProvider({
      repoRoot: activeCloneDir,
      owner: this.connectedRepo.owner,
      repo: this.connectedRepo.name,
      branch: this.connectedBranch,
      runner: this.gitRunner,
      getPat: () => this.patStore.getPat(),
      allowLocalFileProtocol: Boolean(this.localGitCloneUrlOverrideForTests),
      githubApiBaseUrl: this.apiBaseUrl,
      allowInsecureLocalhostTest: this.allowInsecureLocalhostTest,
      fetchFn: this.fetchFn,
    });

    await localProvider.ensureOriginConfigured();
    this.localGitProvider = localProvider;
    this.hydrator.setProvider(localProvider);
    this.cache.invalidateScope();

    this.tracker = new RepositoryStateTracker({
      provider: localProvider,
      cache: this.cache,
      maxMetadataBytes: this.metadataIndexBytes,
      onControlPlaneChanges: async (changedPaths) => {
        await this.applyControlPlaneReload(changedPaths);
      },
    });
    this.engine?.setProvider(this.tracker.wrapStorageProvider(localProvider), localProvider);

    this.memoryPlanner.configure({
      mode: this.settings.memory.mode,
      userCapMb: this.settings.memory.userCapMb,
      desiredMode: 'local-git',
    });
    this.memoryWatchdog.setTracker(this.tracker);
    await this.memoryWatchdog.evaluateNow();

    this.syncCoordinator = new LocalGitSyncCoordinator({
      adapter: {
        getWorkspacePath: () => activeCloneDir,
        fetchOrigin: () => localProvider.fetchOrigin(),
        pushHeadConfirmed: () => localProvider.pushHeadConfirmed(),
        getAheadBehindCounts: () => localProvider.getAheadBehindCounts(),
        fastForwardToRemote: () => localProvider.fastForwardToRemote(),
        clearDivergenceFlag: () => localProvider.clearDivergenceFlag(),
      },
      coordinator: this.coordinator,
      cache: this.cache,
      memoryPlanner: this.memoryPlanner,
      watchdog: this.memoryWatchdog,
      onControlPlaneChanges: async (changedPaths) => {
        const reloaded = await this.hydrator.reloadChangedControlPaths(changedPaths);
        if (reloaded.reloadedDatabases) {
          this.databases = this.hydrator.getDatabasesFile();
          this.engine?.updateConfig(this.repoConfig, this.settings, this.databases);
        }
        if (reloaded.reloadedSettings) {
          this.settings = this.hydrator.getSettings();
          this.engine?.updateConfig(this.repoConfig, this.settings, this.databases);
        }
        if (reloaded.reloadedAuth) {
          const authFile = this.hydrator.getAuthFile();
          this.adminAuth.hydrateAuthFile(authFile);
          this.apiKeys.hydrate(authFile?.apiKeys ?? []);
          this.rbac.hydrate(authFile);
        }
      },
    });
    if (this.enableWatchdog) {
      this.syncCoordinator.startPeriodicSync(this.settings.sync.fetchIntervalMs);
    }
  }

  public async runLocalGitPreflight(): Promise<LocalGitPreflightReport> {
    if (!this.rawProvider || !this.connectedBranch) {
      throw new ServiceUnavailableError('Repository is not connected.');
    }
    const provider = this.rawProvider;
    return runLocalGitPreflight({
      dataDir: this.dataDir,
      branch: this.connectedBranch,
      hasPat: this.patStore.hasPat(),
      repoSummary: this.connectedRepo,
      coordinator: this.coordinator,
      memoryPlanner: this.memoryPlanner,
      watchdog: this.memoryWatchdog,
      checkGitCli: () => this.gitRunner.checkGitCli(),
      checkBranchHead: () => provider.getRepositoryHead(),
    });
  }

  public startLocalGitActivation(): StorageTransitionJob {
    if (!this.modeStateMachine) {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    return this.modeStateMachine.startActivation();
  }

  public startLocalGitDeactivation(removeCloneWorkspace = false): StorageTransitionJob {
    if (!this.modeStateMachine) {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    return this.modeStateMachine.startDeactivation(removeCloneWorkspace);
  }

  public async syncFetchNow(): Promise<LocalGitSyncStatus> {
    if (!this.syncCoordinator) {
      throw new ConfigurationError('local-git mode is not currently active.');
    }
    return this.syncCoordinator.fetchAndReconcile();
  }

  public async syncPushNow(): Promise<LocalGitSyncStatus> {
    if (!this.syncCoordinator) {
      throw new ConfigurationError('local-git mode is not currently active.');
    }
    return this.syncCoordinator.pushPending();
  }

  public async drainLocalGitForShutdown(deadlineMs: number): Promise<boolean> {
    if (!this.syncCoordinator) {
      return true;
    }
    return this.syncCoordinator.drainAndFinalPush(deadlineMs);
  }

  public getSetupState(): {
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
    lifecycleState: EngineLifecycleState;
  } {
    return {
      needsAdminPassword: this.adminAuth.needsAdminPasswordSetup(),
      isBootstrapActive: this.adminAuth.isBootstrapActive(),
      hasEnvPat: this.patStore.isEnvLocked(),
      hasPat: this.patStore.hasPat(),
      maskedPat: this.patStore.getMaskedPat(),
      hasRepo: Boolean(this.connectedRepo),
      repository: this.connectedRepo?.fullName ?? null,
      owner: this.connectedRepo?.owner ?? null,
      repo: this.connectedRepo?.name ?? null,
      branch: this.connectedBranch ?? null,
      privateRepo: this.connectedRepo?.private ?? null,
      lifecycleState: this.lifecycleState,
    };
  }

  public async verifyGitHubPat(
    candidatePat?: string,
    persistRuntimePat = false
  ): Promise<{
    valid: true;
    login: string;
    maskedPat: string | null;
    persistedToHostDisk: boolean;
  }> {
    const cleanCandidate = candidatePat?.trim() || undefined;
    if (
      cleanCandidate &&
      this.patStore.isEnvLocked() &&
      cleanCandidate !== this.patStore.getPat()
    ) {
      throw new ConfigurationError(
        'Cannot override GITDB_GITHUB_PAT via Admin UI while set in environment variables.'
      );
    }

    const patToTest = cleanCandidate ?? this.patStore.getPat();
    if (!patToTest) {
      throw new ConfigurationError('GitHub PAT is required for verification.');
    }

    const client = this.createGitHubClient(patToTest);
    const provider = new GitHubStorageProvider({
      owner: 'placeholder',
      repo: 'placeholder',
      branch: 'main',
      client,
    });
    const user = await provider.getAuthenticatedUser();

    let persistedToHostDisk = false;
    if (persistRuntimePat && cleanCandidate && !this.patStore.isEnvLocked()) {
      const saved = await this.patStore.setRuntimePat(cleanCandidate);
      persistedToHostDisk = saved.persistedToHostDisk;
    }

    const { maskToken } = await import('./config/pat-store.js');
    this.recordLog('info', `Verified GitHub PAT for user ${user.login}`);

    return {
      valid: true,
      login: user.login,
      maskedPat: maskToken(patToTest),
      persistedToHostDisk,
    };
  }

  public async listGitHubRepositories(patOverride?: string): Promise<RepositorySummary[]> {
    const pat = patOverride?.trim() || this.patStore.getPat();
    if (!pat) {
      throw new ConfigurationError('GitHub PAT is required to list accessible repositories.');
    }
    const client = this.createGitHubClient(pat);
    const provider = new GitHubStorageProvider({
      owner: 'placeholder',
      repo: 'placeholder',
      branch: 'main',
      client,
    });
    return provider.listAccessibleRepositories(1, 50);
  }

  public async updateSettings(nextSettings: RepoSettingsFile): Promise<RepoSettingsFile> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const saved = await this.hydrator.saveSettings(nextSettings);
    this.settings = saved;
    this.engine?.updateConfig(this.repoConfig, this.settings);
    this.cache.updatePolicy(this.settings.cache.freshnessPolicy, this.settings.cache.ttlMs);
    this.scheduler.updateLimits({
      maxConcurrent: this.settings.rateLimit.maxConcurrent,
      writePacingMs: this.settings.rateLimit.writePacingMs,
    });
    this.memoryPlanner.configure({
      mode: this.settings.memory.mode,
      userCapMb: this.settings.memory.userCapMb,
      desiredMode: this.settings.desiredMode,
    });
    this.memoryWatchdog.setTracker(this.tracker);
    await this.memoryWatchdog.evaluateNow();
    return saved;
  }

  private buildNextAuthFile(existing: RepoAuthFile): RepoAuthFile {
    const dbUsers = this.rbac.exportUsers();
    const customRoles = this.rbac.exportCustomRoles();
    const version: 1 | 2 =
      dbUsers.length > 0 || customRoles.length > 0 || existing.version === 2
        ? 2
        : AUTH_FILE_VERSION;
    return {
      version,
      admin: existing.admin,
      apiKeys: this.apiKeys.exportRecords(),
      ...(dbUsers.length > 0 ? { dbUsers } : {}),
      ...(customRoles.length > 0 ? { customRoles } : {}),
    };
  }

  public async rotateApiKey(
    id: string
  ): Promise<{ record: RepoApiKeyRecord; plaintextKey: string }> {
    const authFile = this.hydrator.getAuthFile();
    if (!authFile) {
      throw new ConfigurationError('Repository auth file is not initialized.');
    }
    const rotated = this.apiKeys.rotateKey(id);
    await this.hydrator.saveAuthState(this.buildNextAuthFile(authFile));
    return rotated;
  }

  public async revokeApiKey(id: string): Promise<RepoApiKeyRecord> {
    const authFile = this.hydrator.getAuthFile();
    if (!authFile) {
      throw new ConfigurationError('Repository auth file is not initialized.');
    }
    const revoked = this.apiKeys.revokeKey(id);
    await this.hydrator.saveAuthState(this.buildNextAuthFile(authFile));
    return revoked;
  }

  public async rotateAdminPassword(currentPassword: string, newPassword: string): Promise<void> {
    const rotated = await this.adminAuth.rotatePassword(
      currentPassword,
      newPassword,
      this.hydrator.getAuthFile()
    );
    await this.hydrator.saveAuthState(rotated);
  }

  public async saveCollectionSchema(
    collection: string,
    schema: Schema,
    database = DEFAULT_DATABASE_NAME
  ): Promise<void> {
    await this.syncCollectionSchema(collection, schema, database, { strategy: 'update' });
  }

  public async syncCollectionSchema(
    collection: string,
    schema: Schema,
    database = DEFAULT_DATABASE_NAME,
    options: {
      strategy?: 'create-if-missing' | 'update' | undefined;
      expectedRevision?: string | undefined;
    } = {}
  ): Promise<{
    database: string;
    collection: string;
    status: 'created' | 'updated' | 'unchanged';
    drifted: boolean;
    revision?: string | undefined;
    schema: ReturnType<Schema['toSerializableSchema']>;
  }> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const validDb = validateDatabaseName(database);
    const validCollection = validateCollectionName(collection);
    const strategy = options.strategy ?? 'update';
    const existing = this.schemas.get(validCollection, validDb);
    const nextSerialized = schema.toSerializableSchema();

    const stableJson = (val: unknown): string => {
      const sort = (node: unknown): unknown => {
        if (Array.isArray(node)) return node.map(sort);
        if (typeof node === 'object' && node !== null) {
          const obj: Record<string, unknown> = {};
          for (const k of Object.keys(node).sort()) {
            const prop = (node as Record<string, unknown>)[k];
            if (prop !== undefined) obj[k] = sort(prop);
          }
          return obj;
        }
        return node;
      };
      return JSON.stringify(sort(val));
    };

    if (existing) {
      const existingSerialized = existing.toSerializableSchema();
      const identical = stableJson(existingSerialized) === stableJson(nextSerialized);
      if (options.expectedRevision !== undefined) {
        const currentRev = this.hydrator.getSchemaRevision(validCollection, validDb);
        if (!currentRev || currentRev !== options.expectedRevision) {
          throw new PreconditionFailedError('Schema revision does not match If-Match.', {
            expectedRevision: options.expectedRevision,
            currentRevision: currentRev,
          });
        }
      }
      if (identical || strategy === 'create-if-missing') {
        return {
          database: validDb,
          collection: validCollection,
          status: 'unchanged',
          drifted: !identical,
          revision: this.hydrator.getSchemaRevision(validCollection, validDb),
          schema: existingSerialized,
        };
      }
    }

    const nextUnique = schema.getUniqueIndexes();
    const uniqueIndexesChanged =
      nextUnique.length > 0 &&
      (!existing || stableJson(existing.getUniqueIndexes()) !== stableJson(nextUnique));
    const indexesChanged = !existing
      ? schema.indexes.length > 0
      : stableJson(existing.indexes) !== stableJson(schema.indexes);

    if (uniqueIndexesChanged && this.engine) {
      await this.engine.checkUniqueDuplicates(validCollection, schema, {
        database: validDb,
        throwOnDuplicates: true,
      });
    }

    const saved = await this.hydrator.saveSchema(
      validCollection,
      schema,
      validDb,
      options.expectedRevision
    );
    this.databases = this.hydrator.getDatabasesFile();
    this.engine?.updateConfig(this.repoConfig, this.settings, this.databases);

    // Backfill unique and secondary index files for any pre-existing documents
    // created before these constraints/indexes were registered.
    if (indexesChanged && this.engine) {
      await this.engine.rebuildUniqueIndexes(validCollection, {
        database: validDb,
        schema,
        dryRun: false,
      });
    }

    return {
      database: validDb,
      collection: validCollection,
      status: existing ? 'updated' : 'created',
      drifted: false,
      revision: saved.revision,
      schema: nextSerialized,
    };
  }

  public async rebuildCollectionIndexes(
    collection: string,
    options: {
      database?: string | undefined;
      dryRun?: boolean | undefined;
      signal?: AbortSignal | undefined;
    } = {}
  ): Promise<Awaited<ReturnType<GitDBEngine['rebuildUniqueIndexes']>>> {
    if (this.lifecycleState !== 'ready' || !this.engine) {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const validDb = validateDatabaseName(options.database ?? DEFAULT_DATABASE_NAME);
    const validCollection = validateCollectionName(collection);
    return this.engine.rebuildUniqueIndexes(validCollection, {
      database: validDb,
      dryRun: options.dryRun,
      signal: options.signal,
    });
  }

  public async listDatabasesSummary(signal?: AbortSignal): Promise<DatabaseSummaryItem[]> {
    const names = new Set<string>([
      DEFAULT_DATABASE_NAME,
      ...Object.keys(this.databases.databases),
      ...this.schemas.listDatabases(),
    ]);

    const activeProvider = this.localGitProvider ?? this.rawProvider;
    if (activeProvider) {
      const treeProvider: TreeInspectionProvider = activeProvider;
      try {
        const head = await activeProvider.getRepositoryHead(signal);
        const rootTree = await treeProvider.getTree(head.treeSha, { recursive: false, signal });
        const dbDir = rootTree.entries.find(
          (e) => e.type === 'tree' && e.path === DEFAULT_DATABASES_ROOT
        );
        if (dbDir) {
          const dbTree = await treeProvider.getTree(dbDir.sha, { recursive: false, signal });
          for (const entry of dbTree.entries) {
            if (
              entry.type === 'tree' &&
              DATABASE_NAME_REGEX.test(entry.path) &&
              !RESERVED_DATABASE_NAMES.has(entry.path)
            ) {
              names.add(validateDatabaseName(entry.path));
            }
          }
        }
      } catch {
        // Fallback cleanly to known databases when remote tree is absent/unborn.
      }
    }

    return Array.from(names)
      .sort()
      .map((name) => {
        const meta = this.databases.databases[name];
        return {
          name,
          createdAt: meta?.createdAt ?? null,
          legacyRootLayout:
            name === DEFAULT_DATABASE_NAME ? (meta?.legacyRootLayout ?? true) : false,
          schemaMode: meta?.schemaMode ?? this.settings.limits.schemaMode ?? 'flex',
        };
      });
  }

  public async createDatabase(
    name: string,
    schemaMode?: SchemaGovernanceMode
  ): Promise<DatabaseSummaryItem> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const validDb = validateDatabaseName(name);
    const existing = this.databases.databases[validDb];
    if (existing && schemaMode === undefined) {
      return {
        name: validDb,
        createdAt: existing.createdAt,
        legacyRootLayout: Boolean(existing.legacyRootLayout),
        schemaMode: existing.schemaMode ?? this.settings.limits.schemaMode ?? 'flex',
      };
    }
    this.databases = await this.hydrator.ensureDatabaseRegistered(validDb, schemaMode);
    this.engine?.updateConfig(this.repoConfig, this.settings, this.databases);
    const created = this.databases.databases[validDb]!;
    return {
      name: validDb,
      createdAt: created.createdAt,
      legacyRootLayout: Boolean(created.legacyRootLayout),
      schemaMode: created.schemaMode ?? this.settings.limits.schemaMode ?? 'flex',
    };
  }

  public async updateDatabaseSchemaMode(
    name: string,
    schemaMode: SchemaGovernanceMode
  ): Promise<DatabaseSummaryItem> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const validDb = validateDatabaseName(name);
    this.databases = await this.hydrator.ensureDatabaseRegistered(validDb, schemaMode);
    this.engine?.updateConfig(this.repoConfig, this.settings, this.databases);
    const entry = this.databases.databases[validDb]!;
    return {
      name: validDb,
      createdAt: entry.createdAt,
      legacyRootLayout: Boolean(entry.legacyRootLayout),
      schemaMode: entry.schemaMode ?? this.settings.limits.schemaMode ?? 'flex',
    };
  }

  public async deleteDatabase(name: string): Promise<{ deleted: true; name: string }> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const validDb = validateDatabaseName(name);
    if (validDb === DEFAULT_DATABASE_NAME) {
      throw new ConfigurationError('Cannot delete the default database.');
    }
    const existingCollections = await this.listCollectionsSummary(undefined, validDb);
    if (existingCollections.length > 0) {
      throw new ConfigurationError(
        `Database "${validDb}" still contains ${existingCollections.length} collection(s) or schema(s) and cannot be deleted while non-empty.`
      );
    }
    if (this.databases.databases[validDb]) {
      const nextEntries = { ...this.databases.databases };
      delete nextEntries[validDb];
      this.databases = await this.hydrator.saveDatabases({
        ...this.databases,
        databases: nextEntries,
      });
      this.engine?.updateConfig(this.repoConfig, this.settings, this.databases);
    }
    this.schemas.clear(validDb);
    return { deleted: true, name: validDb };
  }

  private async applyControlPlaneReload(changedPaths: readonly string[]): Promise<void> {
    const reloaded = await this.hydrator.reloadChangedControlPaths(changedPaths);
    if (reloaded.reloadedDatabases) {
      this.databases = this.hydrator.getDatabasesFile();
      this.engine?.updateConfig(this.repoConfig, this.settings, this.databases);
    }
    if (reloaded.reloadedSettings) {
      this.settings = this.hydrator.getSettings();
      this.engine?.updateConfig(this.repoConfig, this.settings, this.databases);
      this.cache.updatePolicy(this.settings.cache.freshnessPolicy, this.settings.cache.ttlMs);
      this.scheduler.updateLimits({
        maxConcurrent: this.settings.rateLimit.maxConcurrent,
        writePacingMs: this.settings.rateLimit.writePacingMs,
      });
    }
    if (reloaded.reloadedNetworkSecurity) {
      this.networkAcl.hydrate(this.hydrator.getNetworkSecurityFile());
    }
    if (reloaded.reloadedAuth) {
      const authFile = this.hydrator.getAuthFile();
      this.adminAuth.hydrateAuthFile(authFile);
      this.apiKeys.hydrate(authFile?.apiKeys ?? []);
      this.rbac.hydrate(authFile);
    }
  }

  public getNetworkSecurityPolicy(): RepoNetworkSecurityFile {
    return this.networkAcl.getPolicy();
  }

  private assertNoSelfLockout(
    candidatePolicy: RepoNetworkSecurityFile,
    callerIp: string,
    confirmSelfLockout?: boolean
  ): void {
    if (confirmSelfLockout) return;
    const check = this.networkAcl.evaluatePolicyAgainstIp(candidatePolicy, callerIp, 'admin-ui');
    if (!check.allowed) {
      throw new ConflictError(
        `SELF_LOCKOUT_PREVENTED: This network ACL change would immediately block your active Admin IP (${callerIp}). Pass confirmSelfLockout: true to apply anyway.`,
        {
          code: 'SELF_LOCKOUT_PREVENTED',
          callerIp,
        }
      );
    }
  }

  public async addNetworkRule(input: {
    cidr: string;
    comment?: string | undefined;
    scope?: IpRuleScope | undefined;
    enabled?: boolean | undefined;
    expiresAt?: string | undefined;
  }): Promise<RepoNetworkSecurityFile> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const parsed = parseAndValidateCidr(input.cidr);
    const scope: IpRuleScope = input.scope ?? 'all';
    if (scope !== 'all' && scope !== 'data-api' && scope !== 'admin-ui') {
      throw new ValidationError('Rule scope must be "all", "data-api", or "admin-ui".');
    }
    if (input.expiresAt !== undefined && Number.isNaN(Date.parse(input.expiresAt))) {
      throw new ValidationError('Rule expiresAt must be a valid ISO-8601 timestamp.');
    }

    const current = this.networkAcl.getPolicy();
    const newRule: IpAllowRule = {
      id: `ip_${randomBytes(6).toString('hex')}`,
      cidr: parsed.normalizedCidr,
      ...(input.comment?.trim() ? { comment: input.comment.trim() } : {}),
      scope,
      enabled: input.enabled ?? true,
      ...(input.expiresAt ? { expiresAt: new Date(input.expiresAt).toISOString() } : {}),
      createdAt: new Date().toISOString(),
    };
    const nextPolicy: RepoNetworkSecurityFile = {
      ...current,
      rules: [...current.rules, newRule],
    };
    const saved = await this.hydrator.saveNetworkSecurity(nextPolicy);
    return this.networkAcl.hydrate(saved);
  }

  public async updateNetworkRule(
    ruleId: string,
    updates: {
      cidr?: string | undefined;
      comment?: string | null | undefined;
      scope?: IpRuleScope | undefined;
      enabled?: boolean | undefined;
      expiresAt?: string | null | undefined;
      confirmSelfLockout?: boolean | undefined;
    },
    callerIp: string
  ): Promise<RepoNetworkSecurityFile> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const current = this.networkAcl.getPolicy();
    const idx = current.rules.findIndex((r) => r.id === ruleId);
    if (idx < 0) {
      throw new NotFoundError(`Network ACL rule "${ruleId}" was not found.`);
    }
    const existing = current.rules[idx]!;
    const nextCidr =
      updates.cidr !== undefined
        ? parseAndValidateCidr(updates.cidr).normalizedCidr
        : existing.cidr;
    const nextScope = updates.scope ?? existing.scope;
    if (nextScope !== 'all' && nextScope !== 'data-api' && nextScope !== 'admin-ui') {
      throw new ValidationError('Rule scope must be "all", "data-api", or "admin-ui".');
    }
    if (
      updates.expiresAt !== undefined &&
      updates.expiresAt !== null &&
      Number.isNaN(Date.parse(updates.expiresAt))
    ) {
      throw new ValidationError('Rule expiresAt must be a valid ISO-8601 timestamp.');
    }

    const nextComment =
      updates.comment === null
        ? undefined
        : updates.comment !== undefined
          ? updates.comment.trim() || undefined
          : existing.comment;
    const nextExpiresAt =
      updates.expiresAt === null
        ? undefined
        : updates.expiresAt !== undefined
          ? new Date(updates.expiresAt).toISOString()
          : existing.expiresAt;

    const updatedRule: IpAllowRule = {
      ...existing,
      cidr: nextCidr,
      scope: nextScope,
      enabled: updates.enabled ?? existing.enabled,
      ...(nextComment !== undefined ? { comment: nextComment } : {}),
      ...(nextExpiresAt !== undefined ? { expiresAt: nextExpiresAt } : {}),
    };
    const nextRules = [...current.rules];
    nextRules[idx] = updatedRule;

    const nextPolicy: RepoNetworkSecurityFile = { ...current, rules: nextRules };
    this.assertNoSelfLockout(nextPolicy, callerIp, updates.confirmSelfLockout);
    const saved = await this.hydrator.saveNetworkSecurity(nextPolicy);
    return this.networkAcl.hydrate(saved);
  }

  public async deleteNetworkRule(
    ruleId: string,
    callerIp: string,
    confirmSelfLockout = false
  ): Promise<RepoNetworkSecurityFile> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const current = this.networkAcl.getPolicy();
    if (!current.rules.some((r) => r.id === ruleId)) {
      throw new NotFoundError(`Network ACL rule "${ruleId}" was not found.`);
    }
    const nextPolicy: RepoNetworkSecurityFile = {
      ...current,
      rules: current.rules.filter((r) => r.id !== ruleId),
    };
    this.assertNoSelfLockout(nextPolicy, callerIp, confirmSelfLockout);
    const saved = await this.hydrator.saveNetworkSecurity(nextPolicy);
    return this.networkAcl.hydrate(saved);
  }

  public async updateNetworkSettings(
    updates: {
      mode?: NetworkAclMode | undefined;
      trustedProxyCidrs?: readonly string[] | undefined;
      confirmSelfLockout?: boolean | undefined;
    },
    callerIp: string
  ): Promise<RepoNetworkSecurityFile> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const current = this.networkAcl.getPolicy();
    const nextMode = updates.mode ?? current.mode;
    if (nextMode !== 'allow-all' && nextMode !== 'allowlist') {
      throw new ValidationError('Network ACL mode must be "allow-all" or "allowlist".');
    }
    const nextProxies =
      updates.trustedProxyCidrs !== undefined
        ? updates.trustedProxyCidrs.map((c) => parseAndValidateCidr(c).normalizedCidr)
        : current.trustedProxyCidrs;

    const nextPolicy: RepoNetworkSecurityFile = {
      ...current,
      mode: nextMode,
      trustedProxyCidrs: nextProxies,
    };
    this.assertNoSelfLockout(nextPolicy, callerIp, updates.confirmSelfLockout);
    const saved = await this.hydrator.saveNetworkSecurity(nextPolicy);
    return this.networkAcl.hydrate(saved);
  }

  public async createApiKey(
    input: CreateApiKeyInput
  ): Promise<{ record: RepoApiKeyRecord; plaintextKey: string }> {
    const authFile = this.hydrator.getAuthFile();
    if (!authFile) {
      throw new ConfigurationError(
        'Cannot persist API keys until .gitdb/auth.json is initialized on a private repository.'
      );
    }
    const created = this.apiKeys.createKey(input);
    await this.hydrator.saveAuthState(this.buildNextAuthFile(authFile));
    return created;
  }

  public listDbUsers(authDatabase?: string): DbUserPublicView[] {
    return this.rbac.listUsersPublic(authDatabase);
  }

  public async createDbUser(input: CreateDbUserInput): Promise<DbUserPublicView> {
    const authFile = this.hydrator.getAuthFile();
    if (!authFile) {
      throw new ConfigurationError(
        'Cannot persist database users until .gitdb/auth.json is initialized on a private repository.'
      );
    }
    const created = await this.rbac.createUser(input);
    try {
      await this.hydrator.saveAuthState(this.buildNextAuthFile(authFile));
    } catch (err) {
      this.rbac.hydrate(this.hydrator.getAuthFile());
      throw err;
    }
    return created;
  }

  public async updateDbUser(idOrName: string, input: UpdateDbUserInput): Promise<DbUserPublicView> {
    const authFile = this.hydrator.getAuthFile();
    if (!authFile) {
      throw new ConfigurationError('Repository auth file is not initialized.');
    }
    const updated = await this.rbac.updateUser(idOrName, input);
    try {
      await this.hydrator.saveAuthState(this.buildNextAuthFile(authFile));
    } catch (err) {
      this.rbac.hydrate(this.hydrator.getAuthFile());
      throw err;
    }
    return updated;
  }

  public async deleteDbUser(idOrName: string): Promise<DbUserPublicView> {
    const authFile = this.hydrator.getAuthFile();
    if (!authFile) {
      throw new ConfigurationError('Repository auth file is not initialized.');
    }
    const deleted = this.rbac.deleteUser(idOrName);
    try {
      await this.hydrator.saveAuthState(this.buildNextAuthFile(authFile));
    } catch (err) {
      this.rbac.hydrate(this.hydrator.getAuthFile());
      throw err;
    }
    return deleted;
  }

  public listDbRoles(): ReturnType<RbacEngine['listRoles']> {
    return this.rbac.listRoles();
  }

  public async upsertCustomRole(
    input: UpsertCustomRoleInput,
    mode: 'create' | 'upsert' = 'upsert'
  ): Promise<CustomRoleRecord> {
    const authFile = this.hydrator.getAuthFile();
    if (!authFile) {
      throw new ConfigurationError(
        'Cannot persist custom roles until .gitdb/auth.json is initialized on a private repository.'
      );
    }
    const savedRole = this.rbac.upsertCustomRole(input, mode);
    try {
      await this.hydrator.saveAuthState(this.buildNextAuthFile(authFile));
    } catch (err) {
      this.rbac.hydrate(this.hydrator.getAuthFile());
      throw err;
    }
    return savedRole;
  }

  public async deleteCustomRole(db: string, role: string): Promise<CustomRoleRecord> {
    const authFile = this.hydrator.getAuthFile();
    if (!authFile) {
      throw new ConfigurationError('Repository auth file is not initialized.');
    }
    const deleted = this.rbac.deleteCustomRole(db, role);
    try {
      await this.hydrator.saveAuthState(this.buildNextAuthFile(authFile));
    } catch (err) {
      this.rbac.hydrate(this.hydrator.getAuthFile());
      throw err;
    }
    return deleted;
  }

  public async issueDbUserToken(options: {
    username: string;
    password: string;
    authDatabase?: string | undefined;
    expiresInSeconds?: number | undefined;
  }): Promise<IssuedDbUserToken> {
    if (this.lifecycleState !== 'ready') {
      throw new ServiceUnavailableError('Repository is not hydrated.');
    }
    const user = await this.rbac.authenticatePassword(
      options.username,
      options.password,
      options.authDatabase
    );
    return this.rbac.issueUserToken(user, options.expiresInSeconds);
  }

  public async listCollectionsSummary(
    signal?: AbortSignal,
    database = DEFAULT_DATABASE_NAME
  ): Promise<CollectionSummaryItem[]> {
    const validDb = validateDatabaseName(database);
    const names = new Set<string>(this.schemas.listCollections(validDb));

    const activeProvider = this.localGitProvider ?? this.rawProvider;
    if (activeProvider) {
      const treeProvider: TreeInspectionProvider = activeProvider;
      try {
        const head = await activeProvider.getRepositoryHead(signal);
        const rootTree = await treeProvider.getTree(head.treeSha, { recursive: false, signal });
        const dbCollectionsRoot = databaseCollectionsRoot(validDb, {
          collectionsRoot: this.repoConfig.collectionsRoot,
          legacyRoot:
            this.engine?.isLegacyRootDatabase(validDb) ?? validDb === DEFAULT_DATABASE_NAME,
        });
        const rootParts = dbCollectionsRoot.split('/').filter(Boolean);

        let currentTreeSha: string | undefined = rootTree.sha;
        let currentEntries = rootTree.entries;

        for (const segment of rootParts) {
          const dir = currentEntries.find((e) => e.type === 'tree' && e.path === segment);
          if (!dir) {
            currentTreeSha = undefined;
            break;
          }
          currentTreeSha = dir.sha;
          const nextTree = await treeProvider.getTree(currentTreeSha, { recursive: false, signal });
          currentEntries = nextTree.entries;
        }

        if (currentTreeSha) {
          for (const entry of currentEntries) {
            if (
              entry.type === 'tree' &&
              COLLECTION_NAME_REGEX.test(entry.path) &&
              !RESERVED_COLLECTION_NAMES.has(entry.path)
            ) {
              names.add(validateCollectionName(entry.path));
            }
          }
        }
      } catch {
        // Gracefully fall back to schema-registered collections when remote repo is empty/uninitialized.
      }
    }

    return Array.from(names)
      .sort()
      .map((name) => ({
        name,
        hasSchema: this.schemas.has(name, validDb),
      }));
  }

  public markDraining(): void {
    this.lifecycleState = 'draining';
    this.lifecycleReason = 'Server is draining in-flight requests for shutdown.';
    this.stopBackgroundTasks();
  }

  public markDegraded(reason: string): void {
    this.lifecycleState = 'degraded';
    this.lifecycleReason = reason;
  }
}
