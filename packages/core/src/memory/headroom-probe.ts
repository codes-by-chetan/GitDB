import { readFile } from 'node:fs/promises';
import os from 'node:os';
import v8 from 'node:v8';

const BYTES_PER_MB = 1024 * 1024;

export interface ProbeEnv {
  platform: NodeJS.Platform;
  totalmemBytes: () => number;
  freememBytes: () => number;
  availableParallelism: () => number;
  constrainedMemoryBytes?: () => number | undefined;
  processMemoryUsage: () => NodeJS.MemoryUsage;
  heapSizeLimitBytes: () => number;
  readTextFile: (path: string) => Promise<string | null>;
}

export interface HeadroomSample {
  platform: NodeJS.Platform;
  totalHostMb: number;
  constrainedMemoryMb?: number | undefined;
  cgroupVersion: 'none' | 'v1' | 'v2';
  cgroupLimitMb?: number | undefined;
  cgroupUsageMb?: number | undefined;
  hostAvailableMb: number;
  hardwareCeilingMb: number;
  availableHeadroomMb: number;
  selfRssMb: number;
  heapUsedMb: number;
  externalMb: number;
  arrayBuffersMb: number;
  workerHeapLimitMb: number;
  cpuParallelism: number;
  sampledAtMs: number;
}

const DEFAULT_PROBE_ENV: ProbeEnv = {
  platform: process.platform,
  totalmemBytes: () => os.totalmem(),
  freememBytes: () => os.freemem(),
  availableParallelism: () =>
    typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length,
  constrainedMemoryBytes: () => {
    const procWithConstrained = process as NodeJS.Process & {
      constrainedMemory?: () => number | undefined;
    };
    return typeof procWithConstrained.constrainedMemory === 'function'
      ? procWithConstrained.constrainedMemory()
      : undefined;
  },
  processMemoryUsage: () => process.memoryUsage(),
  heapSizeLimitBytes: () => v8.getHeapStatistics().heap_size_limit,
  readTextFile: async (path: string): Promise<string | null> => {
    try {
      return await readFile(path, 'utf8');
    } catch {
      return null;
    }
  },
};

function parsePositiveInt(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'max') return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

function parseProcMemAvailableBytes(content: string | null): number | undefined {
  if (!content) return undefined;
  const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(content);
  if (!match) return undefined;
  const kb = Number(match[1]);
  return Number.isFinite(kb) && kb >= 0 ? kb * 1024 : undefined;
}

function toMbFloor(bytes: number): number {
  return Math.max(0, Math.floor(bytes / BYTES_PER_MB));
}

function toMbRound(bytes: number): number {
  return Math.max(0, Math.round(bytes / BYTES_PER_MB));
}

/**
 * Probes host and container memory ceilings and live available headroom directly inside Node.js
 * using `process.constrainedMemory()`, Linux cgroup v1/v2 counters, `/proc/meminfo` (`MemAvailable`),
 * `os.freemem()`, and `os.totalmem()`, with zero reliance on external Docker config files.
 */
export async function sampleMemoryHeadroom(
  envOverrides: Partial<ProbeEnv> = {}
): Promise<HeadroomSample> {
  const env: ProbeEnv = { ...DEFAULT_PROBE_ENV, ...envOverrides };

  const totalHostBytes = Math.max(BYTES_PER_MB, env.totalmemBytes());
  const totalHostMb = toMbFloor(totalHostBytes);

  const rawConstrained = env.constrainedMemoryBytes?.();
  const constrainedBytes =
    typeof rawConstrained === 'number' &&
    Number.isFinite(rawConstrained) &&
    rawConstrained > 0 &&
    rawConstrained <= totalHostBytes * 2
      ? rawConstrained
      : undefined;

  let cgroupVersion: 'none' | 'v1' | 'v2' = 'none';
  let cgroupLimitBytes: number | undefined;
  let cgroupUsageBytes: number | undefined;

  if (env.platform === 'linux') {
    const v2Max = parsePositiveInt(await env.readTextFile('/sys/fs/cgroup/memory.max'));
    const v2Current = parsePositiveInt(await env.readTextFile('/sys/fs/cgroup/memory.current'));
    if (v2Max !== undefined && v2Max < totalHostBytes * 0.999) {
      cgroupVersion = 'v2';
      cgroupLimitBytes = v2Max;
      cgroupUsageBytes = v2Current;
    } else {
      const v1Limit = parsePositiveInt(
        await env.readTextFile('/sys/fs/cgroup/memory/memory.limit_in_bytes')
      );
      const v1Usage = parsePositiveInt(
        await env.readTextFile('/sys/fs/cgroup/memory/memory.usage_in_bytes')
      );
      // Kernel reports huge sentinel values (~2^63) when v1 limit is effectively unbounded.
      if (v1Limit !== undefined && v1Limit < totalHostBytes * 0.99) {
        cgroupVersion = 'v1';
        cgroupLimitBytes = v1Limit;
        cgroupUsageBytes = v1Usage;
      }
    }
  }

  let hostAvailableBytes = Math.max(0, env.freememBytes());
  if (env.platform === 'linux') {
    const procMemAvailable = parseProcMemAvailableBytes(await env.readTextFile('/proc/meminfo'));
    if (procMemAvailable !== undefined) {
      hostAvailableBytes = procMemAvailable;
    }
  }

  const ceilingCandidatesMb = [totalHostMb];
  if (constrainedBytes !== undefined) {
    ceilingCandidatesMb.push(toMbFloor(constrainedBytes));
  }
  if (cgroupLimitBytes !== undefined) {
    ceilingCandidatesMb.push(toMbFloor(cgroupLimitBytes));
  }

  const hardwareCeilingMb = Math.max(1, Math.min(...ceilingCandidatesMb));
  const hostAvailableMb = toMbFloor(hostAvailableBytes);

  let availableHeadroomMb = hostAvailableMb;
  if (cgroupLimitBytes !== undefined && cgroupUsageBytes !== undefined) {
    const cgroupRemainingMb = Math.max(0, toMbFloor(cgroupLimitBytes - cgroupUsageBytes));
    availableHeadroomMb = Math.min(cgroupRemainingMb, hostAvailableMb);
  } else if (constrainedBytes !== undefined && constrainedBytes < totalHostBytes * 0.99) {
    // Bound against physical host free memory as well in case the host itself is overcommitted.
    availableHeadroomMb = Math.min(hostAvailableMb, toMbFloor(constrainedBytes));
  }

  const usage = env.processMemoryUsage();
  const workerHeapLimitMb = toMbFloor(env.heapSizeLimitBytes());

  return {
    platform: env.platform,
    totalHostMb,
    constrainedMemoryMb: constrainedBytes !== undefined ? toMbFloor(constrainedBytes) : undefined,
    cgroupVersion,
    cgroupLimitMb: cgroupLimitBytes !== undefined ? toMbFloor(cgroupLimitBytes) : undefined,
    cgroupUsageMb: cgroupUsageBytes !== undefined ? toMbFloor(cgroupUsageBytes) : undefined,
    hostAvailableMb,
    hardwareCeilingMb,
    availableHeadroomMb,
    selfRssMb: toMbRound(usage.rss),
    heapUsedMb: toMbRound(usage.heapUsed),
    externalMb: toMbRound(usage.external),
    arrayBuffersMb: toMbRound(usage.arrayBuffers),
    workerHeapLimitMb,
    cpuParallelism: Math.max(1, env.availableParallelism()),
    sampledAtMs: Date.now(),
  };
}
