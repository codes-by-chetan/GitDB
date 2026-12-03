import { describe, expect, it, vi } from 'vitest';
import {
  DocumentLRU,
  MemoryPlanner,
  MemoryWatchdog,
  RepositoryStateTracker,
  sampleMemoryHeadroom,
  type ProbeEnv,
} from '../src/index.js';

const MB = 1024 * 1024;

function createMockProbeEnv(overrides: {
  platform?: NodeJS.Platform;
  totalHostMb: number;
  freeHostMb: number;
  selfRssMb: number;
  heapUsedMb?: number;
  workerHeapLimitMb?: number;
  constrainedMb?: number;
  files?: Record<string, string>;
}): Partial<ProbeEnv> {
  const files = overrides.files ?? {};
  return {
    platform: overrides.platform ?? 'linux',
    totalmemBytes: () => overrides.totalHostMb * MB,
    freememBytes: () => overrides.freeHostMb * MB,
    availableParallelism: () => 4,
    constrainedMemoryBytes: () =>
      overrides.constrainedMb !== undefined ? overrides.constrainedMb * MB : undefined,
    processMemoryUsage: () => ({
      rss: overrides.selfRssMb * MB,
      heapTotal: (overrides.heapUsedMb ?? 60) * MB,
      heapUsed: (overrides.heapUsedMb ?? 45) * MB,
      external: 8 * MB,
      arrayBuffers: 4 * MB,
    }),
    heapSizeLimitBytes: () => (overrides.workerHeapLimitMb ?? 384) * MB,
    readTextFile: (path: string) => Promise.resolve(files[path] ?? null),
  };
}

describe('HeadroomProbe, MemoryPlanner, and MemoryWatchdog', () => {
  it('detects 512 MB cgroup v2 ceiling on a 64 GB Linux host without Docker config', async () => {
    const sample = await sampleMemoryHeadroom(
      createMockProbeEnv({
        platform: 'linux',
        totalHostMb: 65_536,
        freeHostMb: 40_000,
        selfRssMb: 85,
        constrainedMb: 512,
        files: {
          '/sys/fs/cgroup/memory.max': String(512 * MB),
          '/sys/fs/cgroup/memory.current': String(112 * MB),
          '/proc/meminfo': 'MemTotal:       67108864 kB\nMemAvailable:   40960000 kB\n',
        },
      })
    );

    expect(sample.cgroupVersion).toBe('v2');
    expect(sample.hardwareCeilingMb).toBe(512);
    expect(sample.availableHeadroomMb).toBe(400);
    expect(sample.selfRssMb).toBe(85);
  });

  it('clamps userCapMb downward immediately under sibling pressure and waits for cooldown to expand', async () => {
    let nowMs = 1_000_000;
    let freeHostMb = 3500;
    let selfRssMb = 120;

    const lru = new DocumentLRU(512 * MB);
    const stubProvider = {
      getDocument: () => Promise.resolve(null),
      putDocument: () => Promise.resolve({ revision: 'r1' }),
      deleteDocument: () => Promise.resolve({}),
      listPaths: () => Promise.resolve({ paths: [] }),
      getRepositoryHead: () => Promise.resolve({ commitSha: 'c1', treeSha: 't1' }),
      health: () => Promise.resolve({ ok: true }),
      getTree: () => Promise.resolve({ sha: 't1', entries: [], truncated: false }),
    };
    const tracker = new RepositoryStateTracker({ provider: stubProvider });

    const planner = new MemoryPlanner({
      mode: 'capped',
      userCapMb: 2042,
      desiredMode: 'github-api',
      expansionCooldownMs: 45_000,
      osAndSiblingReserveMb: 200,
      nowFn: () => nowMs,
      probeEnv: {
        platform: 'linux',
        totalmemBytes: () => 4096 * MB,
        freememBytes: () => freeHostMb * MB,
        availableParallelism: () => 4,
        constrainedMemoryBytes: () => undefined,
        processMemoryUsage: () => ({
          rss: selfRssMb * MB,
          heapTotal: 200 * MB,
          heapUsed: 150 * MB,
          external: 10 * MB,
          arrayBuffers: 4 * MB,
        }),
        heapSizeLimitBytes: () => 1800 * MB,
        readTextFile: () =>
          Promise.resolve(
            `MemTotal:        4194304 kB\nMemAvailable:    ${freeHostMb * 1024} kB\n`
          ),
      },
    });

    // Plentiful free host memory -> gets full 2042 MB cap
    const initial = await planner.refreshPlan({ documentLru: lru, tracker });
    expect(initial.effectiveCeilingMb).toBe(2042);
    expect(initial.restartRequired).toBe(false);

    // Neighbor consumes host memory -> availableHeadroom drops to 400 MB -> hostShare = 120 + (400 - 200) = 320 MB
    freeHostMb = 400;
    const shrunk = await planner.refreshPlan({ documentLru: lru, tracker });
    expect(shrunk.shrunkImmediately).toBe(true);
    expect(shrunk.effectiveCeilingMb).toBe(320);
    expect(lru.getStats().maxBytes).toBe(shrunk.partitions.cacheMb * MB);

    // Neighbor exits 10s later -> headroom returns, but expansion waits for 45s hysteresis
    nowMs += 10_000;
    freeHostMb = 3500;
    const duringCooldown = await planner.refreshPlan({ documentLru: lru, tracker });
    expect(duringCooldown.expansionCooldownActive).toBe(true);
    expect(duringCooldown.effectiveCeilingMb).toBe(320);

    // After 45s sustained headroom -> expands smoothly back to 2042 MB
    nowMs += 46_000;
    selfRssMb = 120;
    const expanded = await planner.refreshPlan({ documentLru: lru, tracker });
    expect(expanded.expansionCooldownActive).toBe(false);
    expect(expanded.effectiveCeilingMb).toBe(2042);
  });

  it('triggers soft cache trimming at >=85% RSS and critical shedding at >=92% RSS', async () => {
    let selfRssMb = 300;
    const transitions: Array<{ prev: string; next: string }> = [];

    const lru = new DocumentLRU(160 * MB);
    for (let i = 0; i < 40; i++) {
      lru.set(
        `scope:doc_${i}`,
        { data: 'x'.repeat(2048) },
        {
          id: String(i),
          path: `doc_${i}`,
          revision: `rev_${i}`,
        }
      );
    }
    expect(lru.getStats().entryCount).toBe(40);

    const planner = new MemoryPlanner({
      mode: 'constrained',
      osAndSiblingReserveMb: 48,
      probeEnv: {
        platform: 'win32',
        totalmemBytes: () => 2048 * MB,
        freememBytes: () => 1500 * MB,
        availableParallelism: () => 4,
        constrainedMemoryBytes: () => undefined,
        processMemoryUsage: () => ({
          rss: selfRssMb * MB,
          heapTotal: 250 * MB,
          heapUsed: 200 * MB,
          external: 12 * MB,
          arrayBuffers: 4 * MB,
        }),
        heapSizeLimitBytes: () => 384 * MB,
        readTextFile: () => Promise.resolve(null),
      },
    });

    const transitionSpy = vi.fn((prev: string, next: string) => {
      transitions.push({ prev, next });
    });

    const watchdog = new MemoryWatchdog({
      planner,
      documentLru: lru,
      onPressureTransition: transitionSpy,
    });

    // Normal (<85% of 512 = 435 MB)
    const normal = await watchdog.evaluateNow();
    expect(normal.level).toBe('normal');
    expect(watchdog.shouldShedNonEssentialRead()).toBe(false);

    // Soft (87% of 512 ~ 446 MB)
    selfRssMb = 446;
    const soft = await watchdog.evaluateNow();
    expect(soft.level).toBe('soft');
    expect(watchdog.shouldPauseBackgroundSync()).toBe(true);
    expect(watchdog.shouldShedNonEssentialRead()).toBe(false);
    expect(lru.getStats().entryCount).toBeLessThan(40);
    expect(soft.pressureEvictionsTotal).toBeGreaterThan(0);

    // Critical (94% of 512 ~ 482 MB)
    selfRssMb = 482;
    const critical = await watchdog.evaluateNow();
    expect(critical.level).toBe('critical');
    expect(watchdog.shouldShedNonEssentialRead()).toBe(true);
    expect(watchdog.shouldDeferGitProcess()).toBe(true);
    expect(transitions).toEqual([
      { prev: 'normal', next: 'soft' },
      { prev: 'soft', next: 'critical' },
    ]);
  });
});
