import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MemoryPlanner,
  MemoryWatchdog,
  RepoCommitCoordinator,
  runLocalGitPreflight,
} from '../src/index.js';

const MB = 1024 * 1024;

describe('local-git Preflight Checks (TASK-061)', () => {
  it('passes all 7 checks on healthy host/disk and fails accurately when Git CLI or disk/RAM are insufficient', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'gitdb-preflight-'));
    try {
      const planner = new MemoryPlanner({
        mode: 'capped',
        userCapMb: 1024,
        probeEnv: {
          platform: 'linux',
          totalmemBytes: () => 2048 * MB,
          freememBytes: () => 1400 * MB,
          availableParallelism: () => 4,
          constrainedMemoryBytes: () => undefined,
          processMemoryUsage: () => ({
            rss: 100 * MB,
            heapTotal: 90 * MB,
            heapUsed: 70 * MB,
            external: 8 * MB,
            arrayBuffers: 4 * MB,
          }),
          heapSizeLimitBytes: () => 800 * MB,
          readTextFile: () => Promise.resolve('MemTotal: 2097152 kB\nMemAvailable: 1433600 kB\n'),
        },
      });
      const coordinator = new RepoCommitCoordinator();
      const repoSummary = {
        owner: 'alice',
        name: 'data',
        fullName: 'alice/data',
        private: true,
        defaultBranch: 'main',
        permissions: { pull: true, push: true, admin: true },
      };

      const healthy = await runLocalGitPreflight({
        dataDir: tempDir,
        branch: 'main',
        hasPat: true,
        repoSummary,
        estimatedRepoBytes: 8 * MB,
        coordinator,
        memoryPlanner: planner,
        checkGitCli: () => Promise.resolve({ ok: true, version: 'git version 2.44.0' }),
        checkBranchHead: () =>
          Promise.resolve({ commitSha: 'c'.repeat(40), treeSha: 'f'.repeat(40) }),
        fsOps: {
          getFreeDiskBytes: () => Promise.resolve(512 * MB),
        },
      });

      expect(healthy.eligible).toBe(true);
      expect(healthy.checks.gitCli.ok).toBe(true);
      expect(healthy.checks.diskWritable.ok).toBe(true);
      expect(healthy.checks.diskCapacity.ok).toBe(true);
      expect(healthy.checks.memoryHeadroom.ok).toBe(true);
      expect(healthy.ephemeralWarning).toContain('temporary storage');

      // Low disk + missing Git CLI fails cleanly
      const failing = await runLocalGitPreflight({
        dataDir: tempDir,
        branch: 'main',
        hasPat: true,
        repoSummary,
        estimatedRepoBytes: 200 * MB,
        coordinator,
        memoryPlanner: planner,
        checkGitCli: () => Promise.resolve({ ok: false, error: 'git not found' }),
        checkBranchHead: () =>
          Promise.resolve({ commitSha: 'c'.repeat(40), treeSha: 'f'.repeat(40) }),
        fsOps: {
          getFreeDiskBytes: () => Promise.resolve(10 * MB),
        },
      });

      expect(failing.eligible).toBe(false);
      expect(failing.checks.gitCli.ok).toBe(false);
      expect(failing.checks.diskCapacity.ok).toBe(false);

      // Critical memory watchdog fails memoryHeadroom
      const critPlanner = new MemoryPlanner({
        mode: 'constrained',
        probeEnv: {
          platform: 'linux',
          totalmemBytes: () => 2048 * MB,
          freememBytes: () => 1024 * MB,
          availableParallelism: () => 2,
          constrainedMemoryBytes: () => undefined,
          processMemoryUsage: () => ({
            rss: 495 * MB,
            heapTotal: 400 * MB,
            heapUsed: 380 * MB,
            external: 8 * MB,
            arrayBuffers: 4 * MB,
          }),
          heapSizeLimitBytes: () => 400 * MB,
          readTextFile: () => Promise.resolve('MemAvailable: 1048576 kB\n'),
        },
      });
      const watchdog = new MemoryWatchdog({ planner: critPlanner });
      await watchdog.evaluateNow();

      const lowMem = await runLocalGitPreflight({
        dataDir: tempDir,
        branch: 'main',
        hasPat: true,
        repoSummary,
        coordinator,
        memoryPlanner: critPlanner,
        watchdog,
        checkGitCli: () => Promise.resolve({ ok: true, version: 'git version 2.44.0' }),
        checkBranchHead: () =>
          Promise.resolve({ commitSha: 'c'.repeat(40), treeSha: 'f'.repeat(40) }),
        fsOps: { getFreeDiskBytes: () => Promise.resolve(512 * MB) },
      });
      expect(lowMem.eligible).toBe(false);
      expect(lowMem.checks.memoryHeadroom.ok).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
