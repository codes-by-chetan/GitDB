import { randomBytes } from 'node:crypto';
import {
  AUTH_FILE_VERSION,
  ConfigurationError,
  CONTROL_PLANE_PATHS,
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  ForbiddenError,
  RepoCommitCoordinator,
  SchemaRegistry,
  validateRepoConfig,
  validateRepoSettings,
  type ControlPlaneRepoProvider,
  type RepoAuthFile,
  type RepoConfigFile,
  type RepoEncryptedSecretsFile,
  type RepoSchemaFile,
  type RepoSettingsFile,
  type RepositorySummary,
  type WritePrecondition,
} from '@gitdb/core';
import { Schema, validateCollectionName } from '@gitdb/schema';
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

    // Hydrate collection schemas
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
      auth: this.authFile,
      secrets: this.secrets,
      schemaCount: 0,
    };
  }

  private async loadAllSchemas(): Promise<number> {
    if (!this.provider || !this.schemas) return 0;
    const files = await this.provider.listControlFiles(CONTROL_PLANE_PATHS.SCHEMAS_DIR);
    let loaded = 0;

    for (const filePath of files) {
      if (!filePath.endsWith('.json')) continue;
      const file = await this.provider.readControlFile(filePath);
      if (!file) continue;
      this.fileRevisions.set(filePath, file.revision);
      const parsed = JSON.parse(file.content) as RepoSchemaFile;
      const collection = validateCollectionName(parsed.collection);
      const schema = Schema.fromJSON(parsed.schema);
      this.schemas.set(collection, schema);
      loaded++;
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

  public async saveSchema(collection: string, schema: Schema): Promise<void> {
    const validCollection = validateCollectionName(collection);
    const path = `${CONTROL_PLANE_PATHS.SCHEMAS_DIR}/${validCollection}.json`;
    const record: RepoSchemaFile = {
      collection: validCollection,
      schema: schema.toSerializableSchema(),
      updatedAt: new Date().toISOString(),
    };
    await this.writeSerializedControlFile(path, JSON.stringify(record, null, 2) + '\n');
    this.schemas?.set(validCollection, schema);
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
  public async reloadChangedControlPaths(
    changedPaths: readonly string[]
  ): Promise<{ reloadedSettings: boolean; reloadedAuth: boolean; reloadedSchemas: string[] }> {
    if (!this.provider || !this.schemas) {
      return { reloadedSettings: false, reloadedAuth: false, reloadedSchemas: [] };
    }

    let reloadedSettings = false;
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
          const collection = validateCollectionName(parsed.collection);
          this.schemas.set(collection, Schema.fromJSON(parsed.schema));
          reloadedSchemas.push(collection);
        }
      }
    }

    return { reloadedSettings, reloadedAuth, reloadedSchemas };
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
