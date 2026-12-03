import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ForbiddenError,
  MemoryPlanner,
  MemoryPressureError,
  MemoryWatchdog,
  ProviderError,
} from '@gitdb/core';
import { GitCliRunner, resolveSafeRepoPath, validateGitHubCloneUrl } from '../src/index.js';

describe('Hardened Git CLI Wrapper (US-017)', () => {
  it('checks git CLI availability cleanly', async () => {
    const runner = new GitCliRunner();
    const health = await runner.checkGitCli();
    expect(health.ok).toBe(true);
    expect(health.version).toContain('git version');
  });

  it('blocks SSRF clone URLs and symlink/path escapes outside clone root', () => {
    expect(validateGitHubCloneUrl('https://github.com/octocat/gitdb-data.git')).toEqual({
      url: 'https://github.com/octocat/gitdb-data.git',
      owner: 'octocat',
      repo: 'gitdb-data',
    });

    for (const malicious of [
      'file:///etc/passwd',
      'ssh://git@github.com/alice/repo.git',
      'http://169.254.169.254/latest/meta-data',
      'https://x-access-token:github_pat_secret@github.com/alice/repo.git',
      'https://github.com/alice/../other/repo.git',
    ]) {
      expect(() => validateGitHubCloneUrl(malicious)).toThrow(ForbiddenError);
    }

    const workDir = mkdtempSync(join(tmpdir(), 'gitdb-path-guard-'));
    const outsideDir = mkdtempSync(join(tmpdir(), 'gitdb-outside-'));
    try {
      writeFileSync(join(outsideDir, 'secret.txt'), 'top-secret', 'utf8');
      expect(() => resolveSafeRepoPath(workDir, '../outside/secret.txt')).toThrow(ForbiddenError);

      try {
        symlinkSync(join(outsideDir, 'secret.txt'), join(workDir, 'escape-link'));
        expect(() => resolveSafeRepoPath(workDir, 'escape-link')).toThrow(ForbiddenError);
      } catch {
        // Windows without SeCreateSymbolicLinkPrivilege skips symlink creation cleanly.
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('prevents shell injection, strips PAT from .git/config, and honors MemoryPlanner + Watchdog', async () => {
    const tempBase = mkdtempSync(join(tmpdir(), 'gitdb-bare-test-'));
    const bareRepo = join(tempBase, 'remote.git');
    const cloneDir = join(tempBase, 'clone');
    const secretPat = 'github_pat_unit_test_secret_value';

    try {
      const planner = new MemoryPlanner({ mode: 'constrained' });
      await planner.refreshPlan();
      expect(planner.getGitCliFlags()).toEqual(
        expect.arrayContaining([
          '-c',
          expect.stringMatching(/^pack\.windowMemory=\d+m$/),
          '-c',
          expect.stringMatching(/^pack\.packSizeLimit=\d+m$/),
          '-c',
          expect.stringMatching(/^core\.deltaBaseCacheLimit=\d+m$/),
          '-c',
          'pack.threads=1',
        ])
      );

      const runner = new GitCliRunner({ memoryPlanner: planner });
      await runner.exec(['init', '--bare', bareRepo], { allowLocalFileProtocol: true });
      await runner.exec(['clone', bareRepo, cloneDir], {
        pat: secretPat,
        includePackMemoryFlags: true,
        allowLocalFileProtocol: true,
      });

      // Verify zero PAT inside .git/config
      const gitConfig = readFileSync(join(cloneDir, '.git', 'config'), 'utf8');
      expect(gitConfig).not.toContain(secretPat);

      // Verify shell metacharacters are treated as inert literal commit message (not executed)
      const markerPath = join(tempBase, 'should-not-exist.txt');
      writeFileSync(join(cloneDir, 'doc.json'), '{"ok":true}\n', 'utf8');
      await runner.exec(['-C', cloneDir, 'config', 'user.email', 'test@gitdb.local']);
      await runner.exec(['-C', cloneDir, 'config', 'user.name', 'GitDB Test']);
      await runner.exec(['-C', cloneDir, 'add', 'doc.json']);
      await runner.exec([
        '-C',
        cloneDir,
        'commit',
        '-m',
        `safe literal "; echo pwned > ${markerPath} #`,
      ]);

      expect(() => readFileSync(markerPath, 'utf8')).toThrow();

      // Bounded output cap kills runaway stdout cleanly
      writeFileSync(join(cloneDir, 'big.json'), JSON.stringify({ data: 'x'.repeat(4096) }), 'utf8');
      await runner.exec(['-C', cloneDir, 'add', 'big.json']);
      await runner.exec(['-C', cloneDir, 'commit', '-m', 'add big doc']);
      await expect(
        runner.exec(['-C', cloneDir, 'show', 'HEAD:big.json'], { maxOutputBytes: 1024 })
      ).rejects.toMatchObject({ httpStatus: 500 });

      // Watchdog critical pressure defers heavy pack Git execution
      const MB = 1024 * 1024;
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

      const guardedRunner = new GitCliRunner({ memoryPlanner: critPlanner, watchdog });
      await expect(
        guardedRunner.exec(['status'], { cwd: cloneDir, includePackMemoryFlags: true })
      ).rejects.toBeInstanceOf(MemoryPressureError);

      // Non-existent remote fails cleanly with ProviderError (sanitizing secrets)
      await expect(
        runner.exec(['ls-remote', 'https://invalid.example.invalid/repo.git'], {
          pat: secretPat,
          timeoutMs: 3000,
        })
      ).rejects.toBeInstanceOf(ProviderError);
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  });
});
