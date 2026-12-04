import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  computeWorkerHeapLimitTargetMb,
  MemoryPlanner,
  sampleMemoryHeadroom,
  validateMemoryConfig,
  type MemoryProfileMode,
  type ProbeEnv,
  type StorageMode,
} from '@gitdb/core';

export const RESPAWN_EXIT_CODE = 75;

export interface RespawnForMemoryMessage {
  type: 'respawn-for-memory';
  mode: MemoryProfileMode;
  userCapMb?: number | undefined;
  desiredMode?: StorageMode | undefined;
}

export interface StartupMemoryConfig {
  mode: MemoryProfileMode;
  userCapMb?: number | undefined;
  desiredMode: StorageMode;
}

export function resolveMemoryConfigFromEnv(
  env: Record<string, string | undefined> = process.env
): StartupMemoryConfig {
  const rawMode = (env['GITDB_MEMORY_MODE']?.trim() || 'constrained') as MemoryProfileMode;
  const rawCap = env['GITDB_MEMORY_CAP_MB']?.trim();
  const parsedCap = rawCap ? Number(rawCap) : undefined;
  const desiredMode = (env['GITDB_STORAGE_MODE']?.trim() || 'github-api') as StorageMode;

  validateMemoryConfig(rawMode, parsedCap);

  return {
    mode: rawMode,
    ...(rawMode === 'capped' && parsedCap !== undefined ? { userCapMb: parsedCap } : {}),
    desiredMode,
  };
}

export async function computeStartupWorkerHeapMb(
  config: StartupMemoryConfig,
  probeEnv?: Partial<ProbeEnv>
): Promise<{
  workerMaxOldSpaceMb: number;
  effectiveStartupCapMb: number;
  hardwareCeilingMb: number;
}> {
  const sample = await sampleMemoryHeadroom(probeEnv);
  const planner = new MemoryPlanner({
    mode: config.mode,
    userCapMb: config.userCapMb,
    desiredMode: config.desiredMode,
    probeEnv,
  });
  const snap = await planner.refreshPlan();
  const desiredCapMb = Math.min(snap.profileCapMb, snap.hardwareCeilingMb);
  const workerMaxOldSpaceMb = computeWorkerHeapLimitTargetMb(desiredCapMb, config.desiredMode);

  return {
    workerMaxOldSpaceMb,
    effectiveStartupCapMb: snap.effectiveCeilingMb,
    hardwareCeilingMb: sample.hardwareCeilingMb,
  };
}

export function buildWorkerExecArgv(maxOldSpaceMb: number): string[] {
  const sanitized = Math.max(192, Math.floor(maxOldSpaceMb));
  return [`--max-old-space-size=${sanitized}`];
}

export interface SupervisorOptions {
  workerPath?: string | undefined;
  initialConfig?: StartupMemoryConfig | undefined;
  probeEnv?: Partial<ProbeEnv> | undefined;
}

/**
 * Supervises the GitDB server worker process so V8's boot-time `--max-old-space-size`
 * matches `constrained` (512 MB), `auto`, or `capped` (`800` / `2042` MB), and supports
 * controlled drain-and-respawn when an operator expands the memory cap upward.
 */
export async function launchServerSupervisor(options: SupervisorOptions = {}): Promise<number> {
  const here = dirname(fileURLToPath(import.meta.url));
  const workerPath = options.workerPath ?? join(here, 'main.js');
  let activeConfig = options.initialConfig ?? resolveMemoryConfigFromEnv();

  let activeChild: ChildProcess | null = null;
  let shuttingDown = false;
  let pendingRespawn: StartupMemoryConfig | null = null;

  const forwardSignal = (sig: NodeJS.Signals): void => {
    shuttingDown = true;
    activeChild?.kill(sig);
  };

  process.on('SIGINT', forwardSignal);
  process.on('SIGTERM', forwardSignal);

  try {
    while (!shuttingDown) {
      const sizing = await computeStartupWorkerHeapMb(activeConfig, options.probeEnv);
      const execArgv = buildWorkerExecArgv(sizing.workerMaxOldSpaceMb);

      const exitCode = await new Promise<number>((resolve) => {
        const child = fork(workerPath, [], {
          execArgv,
          env: {
            ...process.env,
            GITDB_MEMORY_MODE: activeConfig.mode,
            ...(activeConfig.userCapMb !== undefined
              ? { GITDB_MEMORY_CAP_MB: String(activeConfig.userCapMb) }
              : {}),
            GITDB_STORAGE_MODE: activeConfig.desiredMode,
          },
          stdio: 'inherit',
        });

        activeChild = child;

        child.on('message', (msg: unknown) => {
          if (
            typeof msg === 'object' &&
            msg !== null &&
            (msg as RespawnForMemoryMessage).type === 'respawn-for-memory'
          ) {
            const m = msg as RespawnForMemoryMessage;
            validateMemoryConfig(m.mode, m.userCapMb);
            pendingRespawn = {
              mode: m.mode,
              userCapMb: m.userCapMb,
              desiredMode: m.desiredMode ?? activeConfig.desiredMode,
            };
          }
        });

        child.once('exit', (code, signal) => {
          activeChild = null;
          if (signal && !shuttingDown) {
            resolve(1);
          } else {
            resolve(code ?? 0);
          }
        });
      });

      if (pendingRespawn && !shuttingDown) {
        activeConfig = pendingRespawn;
        pendingRespawn = null;
        continue;
      }

      if (exitCode === RESPAWN_EXIT_CODE && !shuttingDown) {
        continue;
      }

      return exitCode;
    }

    return 0;
  } finally {
    process.off('SIGINT', forwardSignal);
    process.off('SIGTERM', forwardSignal);
  }
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  const proc = process as NodeJS.Process & { loadEnvFile?: (path?: string) => void };
  if (typeof proc.loadEnvFile === 'function' && existsSync('.env')) {
    try {
      proc.loadEnvFile('.env');
    } catch {
      // Ignore missing or unreadable .env
    }
  }
  void launchServerSupervisor()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error(
        '[gitdb-launcher] Supervisor failed:',
        err instanceof Error ? err.message : String(err)
      );
      process.exit(1);
    });
}
