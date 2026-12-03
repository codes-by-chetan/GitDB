import { access, constants, mkdir, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RepoCommitCoordinator } from '../concurrency/repo-coordinator.js';
import type { MemoryPlanner } from '../memory/planner.js';
import type { MemoryWatchdog } from '../memory/watchdog.js';
import type { RepositoryHead, RepositorySummary } from '../storage/provider.js';

export interface PreflightCheckItem {
  ok: boolean;
  summary: string;
  details?: Record<string, unknown> | undefined;
}

export interface LocalGitPreflightReport {
  eligible: boolean;
  targetMode: 'local-git';
  ephemeralWarning?: string | undefined;
  estimatedRepoBytes: number;
  requiredDiskBytes: number;
  freeDiskBytes: number;
  sampledAt: string;
  checks: {
    gitCli: PreflightCheckItem;
    repositoryAccess: PreflightCheckItem;
    branchState: PreflightCheckItem;
    diskWritable: PreflightCheckItem;
    diskCapacity: PreflightCheckItem;
    memoryHeadroom: PreflightCheckItem;
    activeWrites: PreflightCheckItem;
  };
}

export interface PreflightFsOps {
  ensureDirAndProbeWrite: (dir: string) => Promise<{ ok: boolean; error?: string | undefined }>;
  getFreeDiskBytes: (dir: string) => Promise<number>;
}

export interface LocalGitPreflightInput {
  dataDir?: string | undefined;
  branch: string;
  hasPat: boolean;
  repoSummary?: RepositorySummary | undefined;
  estimatedRepoBytes?: number | undefined;
  minMemoryCeilingMb?: number | undefined;
  coordinator: RepoCommitCoordinator;
  memoryPlanner: MemoryPlanner;
  watchdog?: MemoryWatchdog | undefined;
  checkGitCli: () => Promise<{
    ok: boolean;
    version?: string | undefined;
    error?: string | undefined;
  }>;
  checkBranchHead: () => Promise<RepositoryHead>;
  fsOps?: Partial<PreflightFsOps> | undefined;
}

const DEFAULT_ESTIMATED_REPO_BYTES = 16 * 1024 * 1024;
const SAFETY_DISK_HEADROOM_BYTES = 32 * 1024 * 1024;

const DEFAULT_FS_OPS: PreflightFsOps = {
  async ensureDirAndProbeWrite(dir: string): Promise<{ ok: boolean; error?: string | undefined }> {
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await access(dir, constants.R_OK | constants.W_OK);
      const probeFile = join(dir, `.gitdb-write-probe-${Date.now()}.tmp`);
      await writeFile(probeFile, 'ok', 'utf8');
      await rm(probeFile, { force: true });
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
  async getFreeDiskBytes(dir: string): Promise<number> {
    const stats = await statfs(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  },
};

function detectEphemeralDataDirWarning(dataDir: string | undefined): string | undefined {
  if (!dataDir) {
    return 'GITDB_DATA_DIR is not configured; local-git requires a writable local workspace directory.';
  }
  const lower = dataDir.toLowerCase();
  if (lower.startsWith('/tmp') || lower.includes('\\temp\\') || lower.includes('/var/tmp')) {
    return `GITDB_DATA_DIR (${dataDir}) points to temporary storage; mount a persistent disk volume for durable local-git clones.`;
  }
  return undefined;
}

/**
 * Runs deterministic preflight checks verifying Git CLI, repository permissions, branch state,
 * writable disk & capacity, memory headroom, and coordinator readiness prior to enabling `local-git`.
 */
export async function runLocalGitPreflight(
  input: LocalGitPreflightInput
): Promise<LocalGitPreflightReport> {
  const fsOps: PreflightFsOps = { ...DEFAULT_FS_OPS, ...input.fsOps };
  const minMemMb = input.minMemoryCeilingMb ?? 384;
  const estimatedRepoBytes = Math.max(
    1024 * 1024,
    input.estimatedRepoBytes ?? DEFAULT_ESTIMATED_REPO_BYTES
  );
  const requiredDiskBytes = estimatedRepoBytes * 2 + SAFETY_DISK_HEADROOM_BYTES;

  // 1. Git CLI
  const gitCheckRaw = await input.checkGitCli();
  const gitCli: PreflightCheckItem = gitCheckRaw.ok
    ? {
        ok: true,
        summary: gitCheckRaw.version ?? 'git CLI available',
      }
    : {
        ok: false,
        summary: gitCheckRaw.error ?? 'git CLI binary unavailable.',
      };

  // 2. Repository access & push permission
  const repositoryAccess: PreflightCheckItem =
    input.hasPat && input.repoSummary?.permissions.push
      ? {
          ok: true,
          summary: `Push access verified for ${input.repoSummary.fullName}`,
          details: { private: input.repoSummary.private },
        }
      : {
          ok: false,
          summary: 'GitHub PAT missing or lacks push permission on target repository.',
        };

  // 3. Branch state
  let branchState: PreflightCheckItem;
  try {
    const head = await input.checkBranchHead();
    branchState = {
      ok: true,
      summary: `Branch "${input.branch}" resolved at ${head.commitSha.slice(0, 10)}`,
      details: { commitSha: head.commitSha },
    };
  } catch (err) {
    branchState = {
      ok: false,
      summary: `Branch "${input.branch}" not reachable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // 4 & 5. Disk writable + free capacity
  let diskWritable: PreflightCheckItem;
  let diskCapacity: PreflightCheckItem;
  let freeDiskBytes = 0;

  if (!input.dataDir?.trim()) {
    diskWritable = {
      ok: false,
      summary: 'GITDB_DATA_DIR is not configured.',
    };
    diskCapacity = {
      ok: false,
      summary: 'Cannot check disk capacity without GITDB_DATA_DIR.',
    };
  } else {
    const writeProbe = await fsOps.ensureDirAndProbeWrite(input.dataDir);
    diskWritable = writeProbe.ok
      ? { ok: true, summary: `Writable directory confirmed at ${input.dataDir}` }
      : { ok: false, summary: writeProbe.error ?? 'Directory write probe failed.' };

    if (writeProbe.ok) {
      try {
        freeDiskBytes = await fsOps.getFreeDiskBytes(input.dataDir);
        const freeMb = Math.floor(freeDiskBytes / (1024 * 1024));
        const reqMb = Math.ceil(requiredDiskBytes / (1024 * 1024));
        diskCapacity =
          freeDiskBytes >= requiredDiskBytes
            ? {
                ok: true,
                summary: `${freeMb} MB free (${reqMb} MB required for safe clone)`,
                details: { freeDiskBytes, requiredDiskBytes },
              }
            : {
                ok: false,
                summary: `Insufficient disk space: ${freeMb} MB free, need at least ${reqMb} MB`,
                details: { freeDiskBytes, requiredDiskBytes },
              };
      } catch (err) {
        diskCapacity = {
          ok: false,
          summary: `statfs failed: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    } else {
      diskCapacity = { ok: false, summary: 'Skipped disk capacity check; path not writable.' };
    }
  }

  // 6. Memory headroom for local-git worker + subprocess reserve
  const currentConfig = input.memoryPlanner.getConfig();
  const prevDesired = currentConfig.desiredMode;
  input.memoryPlanner.configure({ ...currentConfig, desiredMode: 'local-git' });
  const plan = await input.memoryPlanner.refreshPlan();
  input.memoryPlanner.configure({ ...currentConfig, desiredMode: prevDesired });

  const criticalPressure = input.watchdog?.shouldDeferGitProcess() ?? false;
  const memoryOk = !criticalPressure && plan.effectiveCeilingMb >= minMemMb;
  const memoryHeadroom: PreflightCheckItem = memoryOk
    ? {
        ok: true,
        summary: `Effective ceiling ${plan.effectiveCeilingMb} MB supports git reserve (${plan.partitions.gitReserveMb} MB)`,
        details: {
          effectiveCeilingMb: plan.effectiveCeilingMb,
          availableHeadroomMb: plan.availableHeadroomMb,
          gitReserveMb: plan.partitions.gitReserveMb,
        },
      }
    : {
        ok: false,
        summary: criticalPressure
          ? 'Critical memory pressure active; deferring local-git activation.'
          : `Effective ceiling ${plan.effectiveCeilingMb} MB below ${minMemMb} MB floor for local-git.`,
      };

  // 7. Coordinator active writes / drain readiness
  const coordStats = input.coordinator.getStats();
  const activeWrites: PreflightCheckItem = !coordStats.draining
    ? {
        ok: true,
        summary: `Coordinator active (${coordStats.queueLength} queued writes)`,
        details: { inFlight: coordStats.inFlight, queueLength: coordStats.queueLength },
      }
    : {
        ok: false,
        summary: 'Server is currently draining for shutdown.',
      };

  const checks = {
    gitCli,
    repositoryAccess,
    branchState,
    diskWritable,
    diskCapacity,
    memoryHeadroom,
    activeWrites,
  };

  const eligible = Object.values(checks).every((c) => c.ok);
  const ephemeralWarning = detectEphemeralDataDirWarning(input.dataDir);

  return {
    eligible,
    targetMode: 'local-git',
    ...(ephemeralWarning ? { ephemeralWarning } : {}),
    estimatedRepoBytes,
    requiredDiskBytes,
    freeDiskBytes,
    sampledAt: new Date().toISOString(),
    checks,
  };
}
