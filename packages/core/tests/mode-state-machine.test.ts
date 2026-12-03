import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ConflictError,
  RepoCommitCoordinator,
  StorageModeStateMachine,
  type LocalGitPreflightReport,
} from '../src/index.js';

function makeReport(eligible: boolean): LocalGitPreflightReport {
  const pass = { ok: true, summary: 'ok' };
  const fail = { ok: false, summary: 'failed' };
  return {
    eligible,
    targetMode: 'local-git',
    estimatedRepoBytes: 1024,
    requiredDiskBytes: 2048,
    freeDiskBytes: 100_000,
    sampledAt: new Date().toISOString(),
    checks: {
      gitCli: eligible ? pass : fail,
      repositoryAccess: pass,
      branchState: pass,
      diskWritable: pass,
      diskCapacity: pass,
      memoryHeadroom: pass,
      activeWrites: pass,
    },
  };
}

describe('StorageModeStateMachine (TASK-062)', () => {
  it('activates local-git through full pipeline, blocks concurrent jobs, and deactivates back cleanly', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'gitdb-sm-'));
    try {
      const onActivateLocalGit = vi.fn(() => Promise.resolve());
      const onActivateGitHubApi = vi.fn(() => Promise.resolve());

      const sm = new StorageModeStateMachine({
        dataDir: tempRoot,
        coordinator: new RepoCommitCoordinator(),
        runPreflight: () => Promise.resolve(makeReport(true)),
        cloneToTempDir: (tempDir) => {
          mkdirSync(join(tempDir, '.gitdb'), { recursive: true });
          writeFileSync(join(tempDir, '.gitdb', 'config.json'), '{}', 'utf8');
          return Promise.resolve();
        },
        validateCloneDir: (dir) => {
          expect(existsSync(join(dir, '.gitdb', 'config.json'))).toBe(true);
          return Promise.resolve();
        },
        reconcileCloneHead: () => Promise.resolve(),
        onActivateLocalGit,
        onActivateGitHubApi,
      });

      const job = sm.startActivation();
      // Second overlapping transition rejected with ConflictError (409)
      expect(() => sm.startActivation()).toThrow(ConflictError);

      const done = await sm.waitForJob(job.jobId);
      expect(done.status).toBe('succeeded');
      expect(done.state).toBe('local-git-ready');
      expect(sm.getState().activeMode).toBe('local-git');
      expect(onActivateLocalGit).toHaveBeenCalledTimes(1);

      const deactJob = sm.startDeactivation(true);
      const deactDone = await sm.waitForJob(deactJob.jobId);
      expect(deactDone.status).toBe('succeeded');
      expect(sm.getState().activeMode).toBe('github-api');
      expect(onActivateGitHubApi).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('rolls back cleanly to api-ready and deletes temporary clone directory on failure', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'gitdb-sm-fail-'));
    try {
      const onActivateGitHubApi = vi.fn(() => Promise.resolve());

      const sm = new StorageModeStateMachine({
        dataDir: tempRoot,
        coordinator: new RepoCommitCoordinator(),
        runPreflight: () => Promise.resolve(makeReport(true)),
        cloneToTempDir: (tempDir) => {
          mkdirSync(tempDir, { recursive: true });
          writeFileSync(join(tempDir, 'partial'), 'dirty', 'utf8');
          return Promise.resolve();
        },
        validateCloneDir: () => Promise.reject(new Error('corrupt clone validation failure')),
        reconcileCloneHead: () => Promise.resolve(),
        onActivateLocalGit: () => Promise.resolve(),
        onActivateGitHubApi,
      });

      const job = sm.startActivation();
      const finished = await sm.waitForJob(job.jobId);
      expect(finished.status).toBe('failed');
      expect(finished.error).toContain('corrupt clone');
      expect(sm.getState().activeMode).toBe('github-api');
      expect(sm.getState().state).toBe('api-ready');
      expect(onActivateGitHubApi).toHaveBeenCalled();

      // Zero orphaned .tmp-clone-* directories left behind
      expect(readdirSync(tempRoot).filter((n) => n.startsWith('.tmp-clone-'))).toHaveLength(0);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
