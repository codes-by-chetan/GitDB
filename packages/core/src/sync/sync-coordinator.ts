import { statfs } from 'node:fs/promises';
import type { RepoCommitCoordinator } from '../concurrency/repo-coordinator.js';
import type { DocumentCachePort } from '../engine.js';
import type { MemoryPlanner } from '../memory/planner.js';
import type { MemoryWatchdog } from '../memory/watchdog.js';

export type LocalGitSyncState = 'idle' | 'fetching' | 'pushing' | 'conflicted' | 'degraded';

export interface LocalGitSyncStatus {
  syncState: LocalGitSyncState;
  localHeadSha?: string | undefined;
  remoteHeadSha?: string | undefined;
  pendingCommits: number;
  lastSuccessfulFetchAt?: string | undefined;
  lastSuccessfulPushAt?: string | undefined;
  lastError?: string | undefined;
  diskFreeBytes?: number | undefined;
  syncErrorsTotal: number;
  finalSyncSuccess?: boolean | undefined;
}

export interface LocalGitSyncAdapter {
  getWorkspacePath: () => string;
  fetchOrigin: () => Promise<void>;
  pushHeadConfirmed: () => Promise<void>;
  getAheadBehindCounts: () => Promise<{
    localHead: string;
    remoteHead: string;
    ahead: number;
    behind: number;
  }>;
  fastForwardToRemote: () => Promise<string[]>;
  clearDivergenceFlag: () => void;
}

export interface SyncCoordinatorOptions {
  adapter: LocalGitSyncAdapter;
  coordinator: RepoCommitCoordinator;
  cache?: DocumentCachePort | undefined;
  memoryPlanner?: MemoryPlanner | undefined;
  watchdog?: MemoryWatchdog | undefined;
  minDiskFreeBytes?: number | undefined;
  onControlPlaneChanges?: ((changedPaths: string[]) => Promise<void> | void) | undefined;
  getFreeDiskBytes?: ((path: string) => Promise<number>) | undefined;
}

/**
 * Serializes periodic and manual `git fetch` / fast-forward reconciliation / safe `git push`
 * operations with `RepoCommitCoordinator` and shutdown drains. Never performs blind auto-merges
 * or `--force` pushes when local and remote histories diverge.
 */
export class LocalGitSyncCoordinator {
  private readonly adapter: LocalGitSyncAdapter;
  private readonly coordinator: RepoCommitCoordinator;
  private readonly cache?: DocumentCachePort | undefined;
  private readonly memoryPlanner?: MemoryPlanner | undefined;
  private readonly watchdog?: MemoryWatchdog | undefined;
  private readonly minDiskFreeBytes: number;
  private readonly onControlPlaneChanges?:
    ((changedPaths: string[]) => Promise<void> | void) | undefined;
  private readonly getFreeDiskBytesFn: (dir: string) => Promise<number>;

  private syncState: LocalGitSyncState = 'idle';
  private localHeadSha?: string | undefined;
  private remoteHeadSha?: string | undefined;
  private pendingCommits = 0;
  private lastSuccessfulFetchAt?: string | undefined;
  private lastSuccessfulPushAt?: string | undefined;
  private lastError?: string | undefined;
  private diskFreeBytes?: number | undefined;
  private syncErrorsTotal = 0;
  private finalSyncSuccess?: boolean | undefined;

  private periodicTimer?: ReturnType<typeof setInterval> | undefined;
  private activeSyncPromise: Promise<LocalGitSyncStatus> | null = null;

  constructor(options: SyncCoordinatorOptions) {
    this.adapter = options.adapter;
    this.coordinator = options.coordinator;
    this.cache = options.cache;
    this.memoryPlanner = options.memoryPlanner;
    this.watchdog = options.watchdog;
    this.minDiskFreeBytes = Math.max(1024 * 1024, options.minDiskFreeBytes ?? 16 * 1024 * 1024);
    this.onControlPlaneChanges = options.onControlPlaneChanges;
    this.getFreeDiskBytesFn =
      options.getFreeDiskBytes ??
      (async (dir: string): Promise<number> => {
        const s = await statfs(dir);
        return Number(s.bavail) * Number(s.bsize);
      });
  }

  public getStatus(): LocalGitSyncStatus {
    return {
      syncState: this.syncState,
      localHeadSha: this.localHeadSha,
      remoteHeadSha: this.remoteHeadSha,
      pendingCommits: this.pendingCommits,
      lastSuccessfulFetchAt: this.lastSuccessfulFetchAt,
      lastSuccessfulPushAt: this.lastSuccessfulPushAt,
      lastError: this.lastError,
      diskFreeBytes: this.diskFreeBytes,
      syncErrorsTotal: this.syncErrorsTotal,
      finalSyncSuccess: this.finalSyncSuccess,
    };
  }

  public startPeriodicSync(intervalMs = 60_000): void {
    if (this.periodicTimer) return;
    this.periodicTimer = setInterval(
      () => {
        void this.fetchAndReconcile().catch(() => {
          // Reflected in getStatus().lastError & syncErrorsTotal
        });
      },
      Math.max(2000, intervalMs)
    );
    this.periodicTimer.unref();
  }

  public stopPeriodicSync(): void {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = undefined;
    }
  }

  private async checkSystemHealthForSync(): Promise<boolean> {
    try {
      const free = await this.getFreeDiskBytesFn(this.adapter.getWorkspacePath());
      this.diskFreeBytes = free;
      if (free < this.minDiskFreeBytes) {
        this.syncState = 'degraded';
        this.lastError = `Critically low free disk (${Math.floor(free / (1024 * 1024))} MB); local-git sync paused.`;
        return false;
      }
    } catch {
      // Ignore statfs transient error if workspace just rotated
    }

    if (this.memoryPlanner) {
      await this.memoryPlanner.refreshPlan();
    }
    if (this.watchdog?.shouldDeferGitProcess()) {
      this.syncState = 'degraded';
      this.lastError = 'Critical memory pressure active; local-git sync deferred.';
      return false;
    }

    return true;
  }

  public async fetchAndReconcile(): Promise<LocalGitSyncStatus> {
    if (this.activeSyncPromise) {
      return this.activeSyncPromise;
    }

    this.activeSyncPromise = this.runSerializedSync('fetching', async () => {
      const healthy = await this.checkSystemHealthForSync();
      if (!healthy) {
        return this.getStatus();
      }

      await this.adapter.fetchOrigin();
      this.lastSuccessfulFetchAt = new Date().toISOString();

      const counts = await this.adapter.getAheadBehindCounts();
      this.localHeadSha = counts.localHead;
      this.remoteHeadSha = counts.remoteHead;
      this.pendingCommits = counts.ahead;

      if (counts.ahead === 0 && counts.behind === 0) {
        this.syncState = 'idle';
        this.lastError = undefined;
        this.adapter.clearDivergenceFlag();
      } else if (counts.ahead === 0 && counts.behind > 0) {
        const changedFiles = await this.adapter.fastForwardToRemote();
        for (const p of changedFiles) {
          this.cache?.invalidate(p);
        }
        const controlChanged = changedFiles.filter((p) => p.startsWith('.gitdb/'));
        if (controlChanged.length > 0 && this.onControlPlaneChanges) {
          await this.onControlPlaneChanges(controlChanged);
        }
        const updated = await this.adapter.getAheadBehindCounts();
        this.localHeadSha = updated.localHead;
        this.remoteHeadSha = updated.remoteHead;
        this.pendingCommits = updated.ahead;
        this.syncState = 'idle';
        this.lastError = undefined;
      } else if (counts.ahead > 0 && counts.behind === 0) {
        this.syncState = 'idle';
        this.lastError = undefined;
      } else {
        // Genuine divergence (ahead > 0 AND behind > 0): NEVER auto-merge or --force!
        this.syncState = 'conflicted';
        this.lastError = `Branch diverged (${counts.ahead} local unpushed vs ${counts.behind} remote commits); manual reconciliation required.`;
      }

      return this.getStatus();
    });

    try {
      return await this.activeSyncPromise;
    } finally {
      this.activeSyncPromise = null;
    }
  }

  public async pushPending(): Promise<LocalGitSyncStatus> {
    if (this.activeSyncPromise) {
      await this.activeSyncPromise.catch(() => undefined);
    }

    this.activeSyncPromise = this.runSerializedSync('pushing', async () => {
      const countsBefore = await this.adapter.getAheadBehindCounts();
      this.localHeadSha = countsBefore.localHead;
      this.remoteHeadSha = countsBefore.remoteHead;
      this.pendingCommits = countsBefore.ahead;

      if (countsBefore.ahead === 0) {
        this.syncState = countsBefore.behind > 0 ? this.syncState : 'idle';
        return this.getStatus();
      }

      if (countsBefore.behind > 0) {
        this.syncState = 'conflicted';
        this.lastError = `Cannot push safely: remote is ahead by ${countsBefore.behind} commit(s).`;
        return this.getStatus();
      }

      await this.adapter.pushHeadConfirmed();
      this.lastSuccessfulPushAt = new Date().toISOString();

      const countsAfter = await this.adapter.getAheadBehindCounts();
      this.localHeadSha = countsAfter.localHead;
      this.remoteHeadSha = countsAfter.remoteHead;
      this.pendingCommits = countsAfter.ahead;
      this.syncState = 'idle';
      this.lastError = undefined;
      return this.getStatus();
    });

    try {
      return await this.activeSyncPromise;
    } finally {
      this.activeSyncPromise = null;
    }
  }

  /**
   * Stops periodic fetches and performs a bounded final push if unpushed local commits exist
   * during SIGTERM/SIGINT graceful shutdown.
   */
  public async drainAndFinalPush(deadlineMs = 15_000): Promise<boolean> {
    this.stopPeriodicSync();
    try {
      const result = await Promise.race([
        this.executeFinalPushSequence(),
        new Promise<boolean>((resolve) => {
          const t = setTimeout(() => resolve(false), Math.max(50, deadlineMs));
          t.unref();
        }),
      ]);
      this.finalSyncSuccess = result;
      return result;
    } catch {
      this.finalSyncSuccess = false;
      return false;
    }
  }

  private async executeFinalPushSequence(): Promise<boolean> {
    if (this.activeSyncPromise) {
      await this.activeSyncPromise.catch(() => undefined);
    }
    const counts = await this.adapter.getAheadBehindCounts();
    this.localHeadSha = counts.localHead;
    this.remoteHeadSha = counts.remoteHead;
    this.pendingCommits = counts.ahead;

    if (counts.ahead === 0) {
      return true;
    }
    if (counts.behind > 0) {
      this.syncState = 'conflicted';
      this.lastError = 'Shutdown final push aborted due to remote divergence.';
      return false;
    }

    await this.adapter.pushHeadConfirmed();
    this.lastSuccessfulPushAt = new Date().toISOString();
    const after = await this.adapter.getAheadBehindCounts();
    this.localHeadSha = after.localHead;
    this.remoteHeadSha = after.remoteHead;
    this.pendingCommits = after.ahead;
    return after.ahead === 0;
  }

  private async runSerializedSync(
    transientState: LocalGitSyncState,
    fn: () => Promise<LocalGitSyncStatus>
  ): Promise<LocalGitSyncStatus> {
    this.syncState = transientState;
    try {
      // Bypass coordinator draining check ONLY if running direct adapter sync before drain,
      // otherwise serialize alongside writes cleanly.
      const stats = this.coordinator.getStats();
      if (stats.draining) {
        return await fn();
      }
      return await this.coordinator.runExclusive(fn);
    } catch (err) {
      this.syncErrorsTotal++;
      this.lastError = err instanceof Error ? err.message : String(err);
      if (
        this.lastError.toLowerCase().includes('diverge') ||
        this.lastError.toLowerCase().includes('conflict')
      ) {
        this.syncState = 'conflicted';
      } else {
        this.syncState = 'degraded';
      }
      throw err;
    }
  }
}
