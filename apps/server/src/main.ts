import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createGitDBApp, type CreatedGitDBApp } from './app.js';
import { GracefulShutdownCoordinator } from './lifecycle/shutdown.js';
import { resolveEnvRepository } from './runtime.js';

export const SERVER_APP_NAME = '@gitdb/server';

function loadDotEnvIfPresent(): void {
  const proc = process as NodeJS.Process & { loadEnvFile?: (path?: string) => void };
  if (typeof proc.loadEnvFile === 'function' && existsSync('.env')) {
    try {
      proc.loadEnvFile('.env');
    } catch {
      // Ignore missing or unreadable .env when launched without one
    }
  }
}

export interface StartServerOptions {
  port?: number | undefined;
  host?: string | undefined;
  logger?: boolean | undefined;
}

export async function startServer(
  options: StartServerOptions = {}
): Promise<CreatedGitDBApp & { shutdownCoordinator: GracefulShutdownCoordinator }> {
  const rawPort = process.env['PORT']?.trim();
  const port = options.port ?? (rawPort ? Number(rawPort) : 3000);
  const host = options.host ?? (process.env['HOST']?.trim() || '0.0.0.0');
  const trustProxy = process.env['GITDB_TRUST_PROXY'] === 'true';

  const rawMemMode = process.env['GITDB_MEMORY_MODE']?.trim();
  const memoryMode =
    rawMemMode === 'auto' || rawMemMode === 'capped' || rawMemMode === 'constrained'
      ? rawMemMode
      : 'constrained';
  const rawCapMb = process.env['GITDB_MEMORY_CAP_MB']?.trim();
  const memoryCapMb = rawCapMb ? Number(rawCapMb) : undefined;

  const resolvedRepo = resolveEnvRepository(
    process.env['GITDB_GITHUB_OWNER'],
    process.env['GITDB_GITHUB_REPO']
  );

  let pendingBootstrapToken: string | undefined;

  const created = createGitDBApp({
    logger: options.logger ?? process.env['NODE_ENV'] !== 'test',
    trustProxy,
    runtimeOptions: {
      envPat: process.env['GITDB_GITHUB_PAT'],
      envOwner: resolvedRepo.owner,
      envRepo: resolvedRepo.repo,
      envBranch: process.env['GITDB_GITHUB_BRANCH'],
      encryptionKeyRaw: process.env['GITDB_ENCRYPTION_KEY'],
      envAdminPasswordHash: process.env['GITDB_ADMIN_PASSWORD_HASH'],
      bootstrapToken: process.env['GITDB_BOOTSTRAP_TOKEN'],
      dataDir: process.env['GITDB_DATA_DIR'],
      apiBaseUrl: process.env['GITDB_GITHUB_API_BASE_URL'],
      memoryMode,
      memoryCapMb,
      enableWatchdog: process.env['NODE_ENV'] !== 'test',
      onBootstrapTokenGenerated: (token) => {
        pendingBootstrapToken = token;
      },
    },
  });

  await created.runtime.initializeFromEnvironment();
  if (pendingBootstrapToken && created.runtime.adminAuth.isBootstrapActive()) {
    console.info(
      `[gitdb] Admin bootstrap token generated (single-use for initial setup): ${pendingBootstrapToken}`
    );
  }
  await created.app.listen({ port, host });
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  console.info(
    `[gitdb] Server ready at http://${displayHost}:${port} (lifecycle=${created.runtime.getLifecycleState()})`
  );

  const shutdownCoordinator = new GracefulShutdownCoordinator({
    app: created.app,
    runtime: created.runtime,
    metrics: created.metrics,
    onBeforeClose: async () => {
      const ok = await created.runtime.drainLocalGitForShutdown(15_000);
      if (!ok) {
        throw new Error('local-git final push failed or timed out during shutdown.');
      }
    },
  });

  const handleSignal = (signal: NodeJS.Signals): void => {
    void shutdownCoordinator.shutdown(signal).then((result) => {
      process.exit(result.exitCode);
    });
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));

  return { ...created, shutdownCoordinator };
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  loadDotEnvIfPresent();
  void startServer().catch((err) => {
    console.error(
      '[gitdb] Failed to start server:',
      err instanceof Error ? err.message : String(err)
    );
    process.exit(1);
  });
}
