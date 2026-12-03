import { describe, expect, it, vi } from 'vitest';
import {
  LocalGitSyncCoordinator,
  RepoCommitCoordinator,
  type LocalGitSyncAdapter,
} from '../src/index.js';

describe('LocalGitSyncCoordinator (TASK-065)', () => {
  it('fast-forwards and invalidates changed paths cleanly when behind remote', async () => {
    const invalidated: string[] = [];
    const adapter: LocalGitSyncAdapter = {
      getWorkspacePath: () => process.cwd(),
      fetchOrigin: vi.fn(() => Promise.resolve()),
      pushHeadConfirmed: vi.fn(() => Promise.resolve()),
      getAheadBehindCounts: vi
        .fn<LocalGitSyncAdapter['getAheadBehindCounts']>()
        .mockResolvedValueOnce({ localHead: 'c1', remoteHead: 'c2', ahead: 0, behind: 1 })
        .mockResolvedValueOnce({ localHead: 'c2', remoteHead: 'c2', ahead: 0, behind: 0 }),
      fastForwardToRemote: vi.fn(() =>
        Promise.resolve(['collections/users/aa/doc1.json', '.gitdb/settings.json'])
      ),
      clearDivergenceFlag: vi.fn(),
    };

    const onControlPlaneChanges = vi.fn();
    const sync = new LocalGitSyncCoordinator({
      adapter,
      coordinator: new RepoCommitCoordinator(),
      cache: {
        get: () => undefined,
        set: () => undefined,
        invalidate: (path) => invalidated.push(path),
        peekRevision: () => undefined,
      },
      onControlPlaneChanges,
      getFreeDiskBytes: () => Promise.resolve(512 * 1024 * 1024),
    });

    const status = await sync.fetchAndReconcile();
    expect(status.syncState).toBe('idle');
    expect(invalidated).toEqual(['collections/users/aa/doc1.json', '.gitdb/settings.json']);
    expect(onControlPlaneChanges).toHaveBeenCalledWith(['.gitdb/settings.json']);
  });

  it('halts in conflicted state on divergence and drains pending commits on shutdown', async () => {
    const pushSpy = vi.fn(() => Promise.resolve());
    let aheadCount = 1;
    let behindCount = 1;

    const adapter: LocalGitSyncAdapter = {
      getWorkspacePath: () => process.cwd(),
      fetchOrigin: () => Promise.resolve(),
      pushHeadConfirmed: () => {
        aheadCount = 0;
        return pushSpy();
      },
      getAheadBehindCounts: () =>
        Promise.resolve({
          localHead: 'l1',
          remoteHead: 'r1',
          ahead: aheadCount,
          behind: behindCount,
        }),
      fastForwardToRemote: () => Promise.resolve([]),
      clearDivergenceFlag: vi.fn(),
    };

    const sync = new LocalGitSyncCoordinator({
      adapter,
      coordinator: new RepoCommitCoordinator(),
      getFreeDiskBytes: () => Promise.resolve(512 * 1024 * 1024),
    });

    // Diverged -> stops cleanly without pushing or auto-merging
    const diverged = await sync.fetchAndReconcile();
    expect(diverged.syncState).toBe('conflicted');
    expect(diverged.pendingCommits).toBe(1);
    expect(await sync.drainAndFinalPush(500)).toBe(false);
    expect(pushSpy).not.toHaveBeenCalled();

    // Non-diverged pending commit drains cleanly with final push on shutdown
    behindCount = 0;
    aheadCount = 1;
    expect(await sync.drainAndFinalPush(500)).toBe(true);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(sync.getStatus().finalSyncSuccess).toBe(true);
  });

  it('degrades safely when free disk falls below threshold', async () => {
    const sync = new LocalGitSyncCoordinator({
      adapter: {
        getWorkspacePath: () => process.cwd(),
        fetchOrigin: vi.fn(() => Promise.resolve()),
        pushHeadConfirmed: vi.fn(() => Promise.resolve()),
        getAheadBehindCounts: () =>
          Promise.resolve({ localHead: 'a', remoteHead: 'a', ahead: 0, behind: 0 }),
        fastForwardToRemote: () => Promise.resolve([]),
        clearDivergenceFlag: vi.fn(),
      },
      coordinator: new RepoCommitCoordinator(),
      minDiskFreeBytes: 64 * 1024 * 1024,
      getFreeDiskBytes: () => Promise.resolve(4 * 1024 * 1024),
    });

    const status = await sync.fetchAndReconcile();
    expect(status.syncState).toBe('degraded');
    expect(status.lastError).toContain('low free disk');
  });
});
