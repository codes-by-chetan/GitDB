import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { RepoCommitCoordinator } from '../concurrency/repo-coordinator.js';
import { ConflictError, ProviderError } from '../errors/domain-error.js';
import type { StorageMode } from '../storage/provider.js';
import type { LocalGitPreflightReport } from './preflight.js';

export type StorageTransitionState =
  | 'api-ready'
  | 'checking'
  | 'cloning'
  | 'validating'
  | 'draining-writes'
  | 'reconciling-HEAD'
  | 'activating'
  | 'local-git-ready'
  | 'deactivating';

export interface StorageTransitionJob {
  jobId: string;
  action: 'activate' | 'deactivate';
  state: StorageTransitionState;
  status: 'running' | 'succeeded' | 'failed';
  progress: number;
  error?: string | undefined;
  startedAt: string;
  finishedAt?: string | undefined;
}

export interface StorageTransitionAdapters {
  dataDir: string;
  activeCloneDirName?: string | undefined;
  coordinator: RepoCommitCoordinator;
  runPreflight: () => Promise<LocalGitPreflightReport>;
  cloneToTempDir: (tempDir: string) => Promise<void>;
  validateCloneDir: (cloneDir: string) => Promise<void>;
  reconcileCloneHead: (cloneDir: string) => Promise<void>;
  onActivateLocalGit: (activeCloneDir: string) => Promise<void>;
  onEnsureCleanBeforeDeactivate?: ((activeCloneDir: string) => Promise<void>) | undefined;
  onActivateGitHubApi: (lockedByCoordinator?: boolean) => Promise<void>;
}

/**
 * Asynchronous, rollback-safe state machine coordinating transitions between `github-api`
 * and `local-git` storage modes without dropping writes or leaving partial temp clones.
 */
export class StorageModeStateMachine {
  private readonly adapters: StorageTransitionAdapters;
  private readonly activeCloneDir: string;
  private activeMode: StorageMode = 'github-api';
  private state: StorageTransitionState = 'api-ready';
  private currentJobId: string | null = null;
  private readonly jobs = new Map<string, StorageTransitionJob>();
  private readonly maxJobs = 32;

  constructor(adapters: StorageTransitionAdapters) {
    this.adapters = adapters;
    this.activeCloneDir = join(adapters.dataDir, adapters.activeCloneDirName ?? 'local-git-repo');
  }

  public getState(): {
    activeMode: StorageMode;
    state: StorageTransitionState;
    activeCloneDir: string;
    activeJob: StorageTransitionJob | null;
  } {
    return {
      activeMode: this.activeMode,
      state: this.state,
      activeCloneDir: this.activeCloneDir,
      activeJob: this.currentJobId ? (this.jobs.get(this.currentJobId) ?? null) : null,
    };
  }

  public getJob(jobId: string): StorageTransitionJob | undefined {
    return this.jobs.get(jobId);
  }

  public markInitialLocalGitReady(): void {
    this.activeMode = 'local-git';
    this.state = 'local-git-ready';
  }

  private createJob(
    action: 'activate' | 'deactivate',
    initialState: StorageTransitionState
  ): StorageTransitionJob {
    if (this.currentJobId) {
      throw new ConflictError('A storage mode transition job is already running.');
    }

    const job: StorageTransitionJob = {
      jobId: randomUUID(),
      action,
      state: initialState,
      status: 'running',
      progress: 10,
      startedAt: new Date().toISOString(),
    };

    if (this.jobs.size >= this.maxJobs) {
      const oldest = this.jobs.keys().next().value;
      if (oldest !== undefined) this.jobs.delete(oldest);
    }
    this.jobs.set(job.jobId, job);
    this.currentJobId = job.jobId;
    this.state = initialState;
    return job;
  }

  private updateJob(
    job: StorageTransitionJob,
    state: StorageTransitionState,
    progress: number
  ): void {
    this.state = state;
    job.state = state;
    job.progress = progress;
  }

  public startActivation(): StorageTransitionJob {
    if (this.activeMode === 'local-git' && this.state === 'local-git-ready') {
      throw new ConflictError('local-git mode is already active.');
    }
    const job = this.createJob('activate', 'checking');
    void this.executeActivation(job);
    return { ...job };
  }

  public startDeactivation(removeCloneWorkspace = false): StorageTransitionJob {
    if (this.activeMode === 'github-api' && this.state === 'api-ready') {
      throw new ConflictError('github-api mode is already active.');
    }
    const job = this.createJob('deactivate', 'deactivating');
    void this.executeDeactivation(job, removeCloneWorkspace);
    return { ...job };
  }

  public async waitForJob(jobId: string): Promise<StorageTransitionJob> {
    while (this.jobs.get(jobId)?.status === 'running') {
      await new Promise((r) => setTimeout(r, 15));
    }
    return this.jobs.get(jobId)!;
  }

  private async executeActivation(job: StorageTransitionJob): Promise<void> {
    const tempDir = join(this.adapters.dataDir, `.tmp-clone-${job.jobId}`);

    try {
      // 1. TOCTOU preflight re-check
      this.updateJob(job, 'checking', 15);
      const report = await this.adapters.runPreflight();
      if (!report.eligible) {
        const failedNames = Object.entries(report.checks)
          .filter(([, v]) => !v.ok)
          .map(([k, v]) => `${k}: ${v.summary}`);
        throw new ProviderError(`Preflight check failed (${failedNames.join('; ')})`, {
          httpStatus: 409,
        });
      }

      // 2. Clone into isolated temporary directory
      this.updateJob(job, 'cloning', 35);
      await this.adapters.cloneToTempDir(tempDir);

      // 3. Validate origin, branch, and .gitdb control-plane layout
      this.updateJob(job, 'validating', 55);
      await this.adapters.validateCloneDir(tempDir);

      // 4. Serialize through coordinator so active writes complete before head reconciliation & swap
      this.updateJob(job, 'draining-writes', 70);
      await this.adapters.coordinator.runExclusive(async () => {
        this.updateJob(job, 'reconciling-HEAD', 80);
        await this.adapters.reconcileCloneHead(tempDir);

        this.updateJob(job, 'activating', 90);
        const backupOldDir = `${this.activeCloneDir}.bak-${Date.now()}`;
        let movedBackup = false;
        if (existsSync(this.activeCloneDir)) {
          await rename(this.activeCloneDir, backupOldDir);
          movedBackup = true;
        }
        try {
          await rename(tempDir, this.activeCloneDir);
          await this.adapters.onActivateLocalGit(this.activeCloneDir);
          if (movedBackup) {
            await rm(backupOldDir, { recursive: true, force: true });
          }
        } catch (swapErr) {
          if (movedBackup && !existsSync(this.activeCloneDir) && existsSync(backupOldDir)) {
            await rename(backupOldDir, this.activeCloneDir);
          }
          throw swapErr;
        }
      });

      this.activeMode = 'local-git';
      this.updateJob(job, 'local-git-ready', 100);
      job.status = 'succeeded';
      job.finishedAt = new Date().toISOString();
    } catch (err) {
      // Rollback cleanly to github-api & clean temp directory
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      await this.adapters.onActivateGitHubApi(false).catch(() => undefined);
      this.activeMode = 'github-api';
      this.state = 'api-ready';
      job.state = 'api-ready';
      job.status = 'failed';
      job.error = err instanceof Error ? err.message : String(err);
      job.finishedAt = new Date().toISOString();
    } finally {
      this.currentJobId = null;
    }
  }

  private async executeDeactivation(
    job: StorageTransitionJob,
    removeCloneWorkspace: boolean
  ): Promise<void> {
    try {
      this.updateJob(job, 'draining-writes', 40);
      await this.adapters.coordinator.runExclusive(async () => {
        if (this.adapters.onEnsureCleanBeforeDeactivate) {
          await this.adapters.onEnsureCleanBeforeDeactivate(this.activeCloneDir);
        }
        this.updateJob(job, 'activating', 80);
        await this.adapters.onActivateGitHubApi(true);
        if (removeCloneWorkspace) {
          await rm(this.activeCloneDir, { recursive: true, force: true });
        }
      });

      this.activeMode = 'github-api';
      this.updateJob(job, 'api-ready', 100);
      job.status = 'succeeded';
      job.finishedAt = new Date().toISOString();
    } catch (err) {
      this.state = this.activeMode === 'local-git' ? 'local-git-ready' : 'api-ready';
      job.state = this.state;
      job.status = 'failed';
      job.error = err instanceof Error ? err.message : String(err);
      job.finishedAt = new Date().toISOString();
    } finally {
      this.currentJobId = null;
    }
  }
}
