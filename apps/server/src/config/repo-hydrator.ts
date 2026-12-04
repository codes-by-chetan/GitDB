import { randomBytes } from 'node:crypto';
import {
  AUTH_FILE_VERSION,
  ConfigurationError,
  CONTROL_PLANE_PATHS,
  createDefaultRepoConfig,
  createDefaultRepoDatabases,
  createDefaultRepoSettings,
  ForbiddenError,
  RepoCommitCoordinator,
  SchemaRegistry,
  validateRepoConfig,
  validateRepoDatabases,
  validateRepoSettings,
  type ControlPlaneRepoProvider,
  type RepoAuthFile,
  type RepoConfigFile,
  type RepoDatabasesFile,
  type RepoEncryptedSecretsFile,
  type RepoSchemaFile,
  type RepoSettingsFile,
  type RepositorySummary,
  type WritePrecondition,
} from '@gitdb/core';
import {
  DEFAULT_DATABASE_NAME,
  Schema,
  validateCollectionName,
  validateDatabaseName,
} from '@gitdb/schema';
import { decryptJson, encryptJson } from '../auth/crypto.js';

const REPO_SECRETS_AAD = 'gitdb:repo-secrets:v1';

export interface DecryptedRepoSecrets {
  sessionSecret?: string | undefined;
  extras?: Record<string, string> | undefined;
}

export interface HydratedRepositoryState {
  repository: RepositorySummary;
  branch: string;
  initializedFresh: boolean;
  repoConfig: RepoConfigFile;
  settings: RepoSettingsFile;
  databases: RepoDatabasesFile;
  auth: RepoAuthFile | null;
  secrets: DecryptedRepoSecrets;
  schemaCount: number;
}

export interface ConnectAndHydrateInput {
  owner: string;
  repo: string;
  branch?: string | undefined;
  provider: ControlPlaneRepoProvider;
  coordinator: RepoCommitCoordinator;
  schemas: SchemaRegistry;
  encryptionKey?: Buffer | undefined;
  initialAdminAuth?: { username: string; passwordHash: string } | undefined;
}

/**
 * Manages loading, validating, initializing, and updating `.gitdb/*` control-plane files
 * inside the user's private GitHub data repository so state survives ephemeral restarts.
 */
export class RepoHydrator {
  private provider?: ControlPlaneRepoProvider | undefined;
  private coordinator?: RepoCommitCoordinator | undefined;
  private schemas?: SchemaRegistry | undefined;
  private encryptionKey?: Buffer | undefined;
  private repoSummary?: RepositorySummary | undefined;
  private branch?: string | undefined;
  private repoConfig: RepoConfigFile = createDefaultRepoConfig();
  private settings: RepoSettingsFile = createDefaultRepoSettings();
  private databases: RepoDatabasesFile = createDefaultRepoDatabases(true);
  private authFile: RepoAuthFile | null = null;
  private secrets: DecryptedRepoSecrets = {};
  private readonly fileRevisions = new Map<string, string>();

  public async connectAndHydrate(input: ConnectAndHydrateInput): Promise<HydratedRepositoryState> {
    this.provider = input.provider;
    this.coordinator = input.coordinator;
    this.schemas = input.schemas;
    this.encryptionKey = input.encryptionKey;

    const repoSummary = await input.provider.getRepositoryMetadata(input.owner, input.repo);
    if (!repoSummary.permissions.push) {
      throw new ForbiddenError('GitHub PAT lacks push/write access to selected repository.');
    }
    if (!repoSummary.private) {
      throw new ForbiddenError(
        'Selected repository is public. GitDB requires a private repository to persist credentials and encrypted secrets.',
        { repository: repoSummary.fullName, private: false }
      );
    }

    this.repoSummary = repoSummary;
    this.branch = input.branch?.trim() || repoSummary.defaultBranch;
    this.fileRevisions.clear();
    input.schemas.clear();

    const existingConfigFile = await input.provider.readControlFile(CONTROL_PLANE_PATHS.CONFIG);
    if (!existingConfigFile) {
      return this.initializeFreshRepo(input.initialAdminAuth);
    }

    this.fileRevisions.set(CONTROL_PLANE_PATHS.CONFIG, existingConfigFile.revision);
    this.repoConfig = validateRepoConfig(JSON.parse(existingConfigFile.content));

    // Hydrate settings.json (or create defaults if absent)
    const settingsFile = await input.provider.readControlFile(CONTROL_PLANE_PATHS.SETTINGS);
    if (settingsFile) {
      this.fileRevisions.set(CONTROL_PLANE_PATHS.SETTINGS, settingsFile.revision);
      this.settings = validateRepoSettings(JSON.parse(settingsFile.content));
    } else {
      this.settings = createDefaultRepoSettings();
      await this.writeSerializedControlFile(
        CONTROL_PLANE_PATHS.SETTINGS,
        JSON.stringify(this.settings, null, 2) + '\n',
        { kind: 'absent' }
      );
    }

    // Hydrate databases.json (or infer backward-compatible defaults if repo predates multi-DB registry)
    const dbControlFile = await input.provider.readControlFile(CONTROL_PLANE_PATHS.DATABASES);
    if (dbControlFile) {
      this.fileRevisions.set(CONTROL_PLANE_PATHS.DATABASES, dbControlFile.revision);
      this.databases = validateRepoDatabases(JSON.parse(dbControlFile.content));
    } else {
      this.databases = createDefaultRepoDatabases(true);
    }

    // Hydrate collection schemas across registered databases
    const schemaCount = await this.loadAllSchemas();

    // Hydrate auth.json
    const authControl = await input.provider.readControlFile(CONTROL_PLANE_PATHS.AUTH);
    if (authControl) {
      this.fileRevisions.set(CONTROL_PLANE_PATHS.AUTH, authControl.revision);
      const parsedAuth = JSON.parse(authControl.content) as RepoAuthFile;
      if (parsedAuth.version !== AUTH_FILE_VERSION) {
        throw new ConfigurationError(
          `Unsupported .gitdb/auth.json version: ${String(parsedAuth.version)}.`
        );
      }
      this.authFile = parsedAuth;
    } else if (input.initialAdminAuth) {
      this.authFile = {
        version: AUTH_FILE_VERSION,
        admin: {
          username: input.initialAdminAuth.username,
          passwordHash: input.initialAdminAuth.passwordHash,
          updatedAt: new Date().toISOString(),
        },
        apiKeys: [],
      };
      await this.writeSerializedControlFile(
        CONTROL_PLANE_PATHS.AUTH,
        JSON.stringify(this.authFile, null, 2) + '\n',
        { kind: 'absent' }
      );
    } else {
      this.authFile = null;
    }

    // Hydrate secrets.enc.json (fail loudly without corrupting repo if key is missing/wrong)
    const secretsControl = await input.provider.readControlFile(CONTROL_PLANE_PATHS.SECRETS);
    if (secretsControl) {
      this.fileRevisions.set(CONTROL_PLANE_PATHS.SECRETS, secretsControl.revision);
      if (!this.encryptionKey) {
        throw new ConfigurationError(
          'Repository contains .gitdb/secrets.enc.json, but GITDB_ENCRYPTION_KEY is not configured.'
        );
      }
      const parsedEnc = JSON.parse(secretsControl.content) as RepoEncryptedSecretsFile;
      this.secrets = decryptJson<DecryptedRepoSecrets>(
        parsedEnc,
        this.encryptionKey,
        REPO_SECRETS_AAD
      );
    } else if (this.encryptionKey) {
      this.secrets = { sessionSecret: randomBytes(32).toString('hex') };
      await this.saveEncryptedSecrets(this.secrets);
    } else {
      this.secrets = {};
    }

    return {
      repository: repoSummary,
      branch: this.branch,
      initializedFresh: false,
      repoConfig: this.repoConfig,
      settings: this.settings,
      databases: this.databases,
      auth: this.authFile,
      secrets: this.secrets,
      schemaCount,
    };
  }

  private async initializeFreshRepo(initialAdminAuth?: {
    username: string;
    passwordHash: string;
  }): Promise<HydratedRepositoryState> {
    this.repoConfig = createDefaultRepoConfig();
    this.settings = createDefaultRepoSettings();
    this.databases = createDefaultRepoDatabases(true);

    await this.writeSerializedControlFile(
      CONTROL_PLANE_PATHS.CONFIG,
      JSON.stringify(this.repoConfig, null, 2) + '\n',
      { kind: 'absent' }
    );
    await this.writeSerializedControlFile(
      CONTROL_PLANE_PATHS.SETTINGS,
      JSON.stringify(this.settings, null, 2) + '\n',
      { kind: 'absent' }
    );
    await this.writeSerializedControlFile(
      CONTROL_PLANE_PATHS.DATABASES,
      JSON.stringify(this.databases, null, 2) + '\n',
      { kind: 'absent' }
    );

    if (initialAdminAuth) {
      this.authFile = {
        version: AUTH_FILE_VERSION,
        admin: {
          username: initialAdminAuth.username,
          passwordHash: initialAdminAuth.passwordHash,
          updatedAt: new Date().toISOString(),
        },
        apiKeys: [],
      };
      await this.writeSerializedControlFile(
        CONTROL_PLANE_PATHS.AUTH,
        JSON.stringify(this.authFile, null, 2) + '\n',
        { kind: 'absent' }
      );
    } else {
      this.authFile = null;
    }

    if (this.encryptionKey) {
      this.secrets = { sessionSecret: randomBytes(32).toString('hex') };
      await this.saveEncryptedSecrets(this.secrets);
    } else {
      this.secrets = {};
    }

    return {
      repository: this.repoSummary!,
      branch: this.branch!,
      initializedFresh: true,
      repoConfig: this.repoConfig,
      settings: this.settings,
      databases: this.databases,
      auth: this.authFile,
      secrets: this.secrets,
      schemaCount: 0,
    };
  }

  private async loadSchemasFromDir(dirPath: string, fallbackDb: string): Promise<number> {
    if (!this.provider || !this.schemas) return 0;
    const files = await this.provider.listControlFiles(dirPath);
    let loaded = 0;

    for (const filePath of files) {
      if (!filePath.endsWith('.json')) continue;
      const file = await this.provider.readControlFile(filePath);
      if (!file) continue;
      this.fileRevisions.set(filePath, file.revision);
      const parsed = JSON.parse(file.content) as RepoSchemaFile;
      const dbName = validateDatabaseName(parsed.database ?? fallbackDb);
      const collection = validateCollectionName(parsed.collection);
      const schema = Schema.fromJSON(parsed.schema);
      this.schemas.set(collection, schema, dbName);
      loaded++;
    }
    return loaded;
  }

  private async loadAllSchemas(): Promise<number> {
    let loaded = await this.loadSchemasFromDir(
      CONTROL_PLANE_PATHS.SCHEMAS_DIR,
      DEFAULT_DATABASE_NAME
    );
    for (const dbName of Object.keys(this.databases.databases)) {
      loaded += await this.loadSchemasFromDir(
        `${CONTROL_PLANE_PATHS.DATABASES_DIR}/${dbName}/schemas`,
        dbName
      );
    }
    return loaded;
  }

  public setProvider(provider: ControlPlaneRepoProvider): void {
    this.provider = provider;
  }

  private assertPrivateRepoForCredentials(): void {
    if (!this.repoSummary?.private) {
      throw new ForbiddenError(
        'Refusing to persist credentials or encrypted secrets to a non-private repository.'
      );
    }
  }

  private async writeSerializedControlFile(
    path: string,
    content: string,
    explicitPrecondition?: WritePrecondition,
    alreadyLockedByCoordinator = false
  ): Promise<void> {
    if (!this.provider || !this.coordinator) {
      throw new ConfigurationError('RepoHydrator is not connected to a repository.');
    }
    const provider = this.provider;
    const knownRev = this.fileRevisions.get(path);
    const precondition: WritePrecondition =
      explicitPrecondition ??
      (knownRev ? { kind: 'revision', revision: knownRev } : { kind: 'absent' });

    const executeWrite = () =>
      provider.writeControlFile(path, content, precondition, {
        commitMessage: `gitdb: update ${path}`,
      });

    const res = alreadyLockedByCoordinator
      ? await executeWrite()
      : await this.coordinator.runExclusive(executeWrite);
    this.fileRevisions.set(path, res.revision);
  }

  public async saveSettings(
    nextSettings: RepoSettingsFile,
    options: { alreadyLockedByCoordinator?: boolean | undefined } = {}
  ): Promise<RepoSettingsFile> {
    const validated = validateRepoSettings(nextSettings);
    await this.writeSerializedControlFile(
      CONTROL_PLANE_PATHS.SETTINGS,
      JSON.stringify(validated, null, 2) + '\n',
      undefined,
      Boolean(options.alreadyLockedByCoordinator)
    );
    this.settings = validated;
    return validated;
  }

  public async saveDatabases(nextDatabases: RepoDatabasesFile): Promise<RepoDatabasesFile> {
    const validated = validateRepoDatabases(nextDatabases);
    await this.writeSerializedControlFile(
      CONTROL_PLANE_PATHS.DATABASES,
      JSON.stringify(validated, null, 2) + '\n'
    );
    this.databases = validated;
    return validated;
  }

  public async ensureDatabaseRegistered(database: string): Promise<RepoDatabasesFile> {
    const validDb = validateDatabaseName(database);
    if (this.databases.databases[validDb]) {
      return this.databases;
    }
    const next: RepoDatabasesFile = {
      ...this.databases,
      databases: {
        ...this.databases.databases,
        [validDb]: {
          name: validDb,
          createdAt: new Date().toISOString(),
        },
      },
    };
    return this.saveDatabases(next);
  }

  public async saveSchema(
    collection: string,
    schema: Schema,
    database = DEFAULT_DATABASE_NAME
  ): Promise<void> {
    const validDb = validateDatabaseName(database);
    const validCollection = validateCollectionName(collection);
    await this.ensureDatabaseRegistered(validDb);

    const isLegacyDefault =
      validDb === DEFAULT_DATABASE_NAME &&
      (this.databases.databases[DEFAULT_DATABASE_NAME]?.legacyRootLayout ?? true);
    const path = isLegacyDefault
      ? `${CONTROL_PLANE_PATHS.SCHEMAS_DIR}/${validCollection}.json`
      : `${CONTROL_PLANE_PATHS.DATABASES_DIR}/${validDb}/schemas/${validCollection}.json`;

    const record: RepoSchemaFile = {
      ...(isLegacyDefault ? {} : { database: validDb }),
      collection: validCollection,
      schema: schema.toSerializableSchema(),
      updatedAt: new Date().toISOString(),
    };
    await this.writeSerializedControlFile(path, JSON.stringify(record, null, 2) + '\n');
    this.schemas?.set(validCollection, schema, validDb);
  }

  public async saveAuthState(auth: RepoAuthFile): Promise<void> {
    this.assertPrivateRepoForCredentials();
    await this.writeSerializedControlFile(
      CONTROL_PLANE_PATHS.AUTH,
      JSON.stringify(auth, null, 2) + '\n'
    );
    this.authFile = auth;
  }

  public async saveEncryptedSecrets(secrets: DecryptedRepoSecrets): Promise<void> {
    this.assertPrivateRepoForCredentials();
    if (!this.encryptionKey) {
      throw new ConfigurationError(
        'Cannot write .gitdb/secrets.enc.json without GITDB_ENCRYPTION_KEY.'
      );
    }
    const encrypted = encryptJson(secrets, this.encryptionKey, REPO_SECRETS_AAD);
    await this.writeSerializedControlFile(
      CONTROL_PLANE_PATHS.SECRETS,
      JSON.stringify(encrypted, null, 2) + '\n'
    );
    this.secrets = secrets;
  }

  /**
   * Reloads `.gitdb/*` control-plane files modified externally on GitHub (triggered by change detection).
   */
  public async reloadChangedControlPaths(changedPaths: readonly string[]): Promise<{
    reloadedSettings: boolean;
    reloadedDatabases: boolean;
    reloadedAuth: boolean;
    reloadedSchemas: string[];
  }> {
    if (!this.provider || !this.schemas) {
      return {
        reloadedSettings: false,
        reloadedDatabases: false,
        reloadedAuth: false,
        reloadedSchemas: [],
      };
    }

    let reloadedSettings = false;
    let reloadedDatabases = false;
    let reloadedAuth = false;
    const reloadedSchemas: string[] = [];

    for (const path of changedPaths) {
      if (path === CONTROL_PLANE_PATHS.SETTINGS) {
        const file = await this.provider.readControlFile(path);
        if (file) {
          this.fileRevisions.set(path, file.revision);
          this.settings = validateRepoSettings(JSON.parse(file.content));
          reloadedSettings = true;
        }
      } else if (path === CONTROL_PLANE_PATHS.DATABASES) {
        const file = await this.provider.readControlFile(path);
        if (file) {
          this.fileRevisions.set(path, file.revision);
          this.databases = validateRepoDatabases(JSON.parse(file.content));
          reloadedDatabases = true;
        }
      } else if (path === CONTROL_PLANE_PATHS.AUTH) {
        const file = await this.provider.readControlFile(path);
        if (file) {
          this.fileRevisions.set(path, file.revision);
          this.authFile = JSON.parse(file.content) as RepoAuthFile;
          reloadedAuth = true;
        }
      } else if (path.startsWith(`${CONTROL_PLANE_PATHS.SCHEMAS_DIR}/`) && path.endsWith('.json')) {
        const file = await this.provider.readControlFile(path);
        if (file) {
          this.fileRevisions.set(path, file.revision);
          const parsed = JSON.parse(file.content) as RepoSchemaFile;
          const dbName = validateDatabaseName(parsed.database ?? DEFAULT_DATABASE_NAME);
          const collection = validateCollectionName(parsed.collection);
          this.schemas.set(collection, Schema.fromJSON(parsed.schema), dbName);
          reloadedSchemas.push(`${dbName}:${collection}`);
        }
      } else if (
        path.startsWith(`${CONTROL_PLANE_PATHS.DATABASES_DIR}/`) &&
        path.endsWith('.json')
      ) {
        const segments = path.slice(`${CONTROL_PLANE_PATHS.DATABASES_DIR}/`.length).split('/');
        if (segments.length === 3 && segments[1] === 'schemas') {
          const file = await this.provider.readControlFile(path);
          if (file) {
            this.fileRevisions.set(path, file.revision);
            const parsed = JSON.parse(file.content) as RepoSchemaFile;
            const dbName = validateDatabaseName(parsed.database ?? segments[0]);
            const collection = validateCollectionName(parsed.collection);
            this.schemas.set(collection, Schema.fromJSON(parsed.schema), dbName);
            reloadedSchemas.push(`${dbName}:${collection}`);
          }
        }
      }
    }

    return { reloadedSettings, reloadedDatabases, reloadedAuth, reloadedSchemas };
  }

  public getDatabasesFile(): RepoDatabasesFile {
    return this.databases;
  }

  public getAuthFile(): RepoAuthFile | null {
    return this.authFile;
  }

  public getSettings(): RepoSettingsFile {
    return this.settings;
  }

  public getRepoConfig(): RepoConfigFile {
    return this.repoConfig;
  }

  public getSessionSecret(): string | undefined {
    return this.secrets.sessionSecret;
  }
}
