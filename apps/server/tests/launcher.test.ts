import { describe, expect, it } from 'vitest';
import {
  buildWorkerExecArgv,
  computeStartupWorkerHeapMb,
  resolveMemoryConfigFromEnv,
} from '../src/launcher.js';

const MB = 1024 * 1024;

describe('Launcher V8 --max-old-space-size sizing', () => {
  it('computes scaled worker heap limits for constrained (512 MB), capped (800, 2042 MB), and auto', async () => {
    const host4GbProbe = {
      platform: 'linux' as const,
      totalmemBytes: () => 4096 * MB,
      freememBytes: () => 3000 * MB,
      availableParallelism: () => 4,
      constrainedMemoryBytes: () => undefined,
      processMemoryUsage: () => ({
        rss: 40 * MB,
        heapTotal: 30 * MB,
        heapUsed: 20 * MB,
        external: 4 * MB,
        arrayBuffers: 2 * MB,
      }),
      heapSizeLimitBytes: () => 512 * MB,
      readTextFile: () => Promise.resolve('MemAvailable: 3072000 kB\n'),
    };

    const constrained = await computeStartupWorkerHeapMb(
      { mode: 'constrained', desiredMode: 'github-api' },
      host4GbProbe
    );
    expect(buildWorkerExecArgv(constrained.workerMaxOldSpaceMb)).toEqual([
      `--max-old-space-size=${constrained.workerMaxOldSpaceMb}`,
    ]);
    expect(constrained.workerMaxOldSpaceMb).toBeLessThanOrEqual(512);
    expect(constrained.workerMaxOldSpaceMb).toBeGreaterThanOrEqual(300);

    const capped800 = await computeStartupWorkerHeapMb(
      { mode: 'capped', userCapMb: 800, desiredMode: 'github-api' },
      host4GbProbe
    );
    const capped2042 = await computeStartupWorkerHeapMb(
      { mode: 'capped', userCapMb: 2042, desiredMode: 'github-api' },
      host4GbProbe
    );

    expect(capped800.workerMaxOldSpaceMb).toBeGreaterThan(constrained.workerMaxOldSpaceMb);
    expect(capped2042.workerMaxOldSpaceMb).toBeGreaterThan(capped800.workerMaxOldSpaceMb);
    expect(capped2042.workerMaxOldSpaceMb).toBeLessThan(2042);

    expect(
      resolveMemoryConfigFromEnv({ GITDB_MEMORY_MODE: 'capped', GITDB_MEMORY_CAP_MB: '800' })
    ).toEqual({
      mode: 'capped',
      userCapMb: 800,
      desiredMode: 'github-api',
    });
  });
});
