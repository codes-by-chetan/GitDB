import { GitDBAuthError, GitDBClientError } from '@gitdb/client';
import type { GitDBContext } from '../config/gitdb.config.js';

export interface SystemHealthStatus {
  express: {
    status: 'ok';
    uptimeSeconds: number;
    nodeVersion: string;
    ephemeralAuthSecret: boolean;
  };
  gitdb: {
    endpoint: string;
    apiKeyConfigured: boolean;
    status: 'ready' | 'awaiting-setup' | 'auth-error' | 'unreachable' | 'missing-api-key';
    lifecycleState: string | null;
    repository: string | null;
    branch: string | null;
    collectionsCount: number | null;
    message: string;
  };
}

export class SystemService {
  constructor(private readonly gitdb: GitDBContext) {}

  public async getHealthStatus(): Promise<SystemHealthStatus> {
    const baseExpress = {
      status: 'ok' as const,
      uptimeSeconds: Math.round(process.uptime()),
      nodeVersion: process.version,
      ephemeralAuthSecret: this.gitdb.config.isEphemeralAuthSecret,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);

    try {
      const readiness = await this.gitdb.db.healthReady(controller.signal);

      if (!this.gitdb.config.hasConfiguredApiKey) {
        return {
          express: baseExpress,
          gitdb: {
            endpoint: this.gitdb.config.gitdbUrl,
            apiKeyConfigured: false,
            status: 'missing-api-key',
            lifecycleState: readiness.lifecycleState,
            repository: readiness.repository,
            branch: readiness.branch,
            collectionsCount: null,
            message:
              'GitDB server is reachable, but GITDB_API_KEY is not set in .env for Express backend authentication.',
          },
        };
      }

      try {
        const collections = await this.gitdb.database.listCollections(controller.signal);
        return {
          express: baseExpress,
          gitdb: {
            endpoint: this.gitdb.config.gitdbUrl,
            apiKeyConfigured: true,
            status: 'ready',
            lifecycleState: readiness.lifecycleState,
            repository: readiness.repository,
            branch: readiness.branch,
            collectionsCount: collections.length,
            message: 'Connected to GitDB server with valid API credentials.',
          },
        };
      } catch (err) {
        if (err instanceof GitDBAuthError) {
          return {
            express: baseExpress,
            gitdb: {
              endpoint: this.gitdb.config.gitdbUrl,
              apiKeyConfigured: true,
              status: 'auth-error',
              lifecycleState: readiness.lifecycleState,
              repository: readiness.repository,
              branch: readiness.branch,
              collectionsCount: null,
              message:
                'GitDB rejected GITDB_API_KEY (401/403). Check the key or regenerate one with collections:read & documents:* scopes.',
            },
          };
        }
        throw err;
      }
    } catch (err) {
      if (err instanceof GitDBClientError && err.status === 503) {
        return {
          express: baseExpress,
          gitdb: {
            endpoint: this.gitdb.config.gitdbUrl,
            apiKeyConfigured: this.gitdb.config.hasConfiguredApiKey,
            status: 'awaiting-setup',
            lifecycleState: 'awaiting-github-setup',
            repository: null,
            branch: null,
            collectionsCount: null,
            message:
              'GitDB server is online but still awaiting initial GitHub setup in GitDB Studio.',
          },
        };
      }

      const detail = err instanceof Error ? err.message : 'Unable to reach GitDB server.';
      return {
        express: baseExpress,
        gitdb: {
          endpoint: this.gitdb.config.gitdbUrl,
          apiKeyConfigured: this.gitdb.config.hasConfiguredApiKey,
          status: 'unreachable',
          lifecycleState: null,
          repository: null,
          branch: null,
          collectionsCount: null,
          message: `Cannot reach GitDB at ${this.gitdb.config.gitdbUrl}: ${detail}`,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
