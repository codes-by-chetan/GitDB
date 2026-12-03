import type { DocumentLRU } from '../cache/document-lru.js';
import { ConfigurationError } from '../errors/domain-error.js';
import type { RepositoryStateTracker } from '../repository-state/tracker.js';
import type { StorageMode } from '../storage/provider.js';
import { MIN_MEMORY_CAP_MB, type MemoryProfileMode } from '../storage/repo-files.js';
import { sampleMemoryHeadroom, type HeadroomSample, type ProbeEnv } from './headroom-probe.js';

export interface MemoryPartitionBudgets {
  baselineMb: number;
  gitReserveMb: number;
  buffersMb: number;
  cacheMb: number;
  metadataMb: number;
  workingTargetMb: number;
  gitPackWindowMemoryMb: number;
  gitPackSizeLimitMb: number;
  gitDeltaBaseCacheLimitMb: number;
}

export interface MemoryPlanSnapshot {
  profile: MemoryProfileMode;
  userCapMb?: number | undefined;
  desiredMode: StorageMode;
  profileCapMb: number;
  hardwareCeilingMb: number;
  availableHeadroomMb: number;
  osAndSiblingReserveMb: number;
  hostShareMb: number;
  rawTargetCeilingMb: number;
  effectiveCeilingMb: number;
  workerHeapLimitMb: number;
  targetWorkerHeapMb: number;
  restartRequired: boolean;
  shrunkImmediately: boolean;
  expansionCooldownActive: boolean;
  partitions: MemoryPartitionBudgets;
  sample: HeadroomSample;
}

export interface MemoryPlannerOptions {
  mode?: MemoryProfileMode | undefined;
  userCapMb?: number | undefined;
  desiredMode?: StorageMode | undefined;
  expansionCooldownMs?: number | undefined;
  expansionStepThresholdMb?: number | undefined;
  osAndSiblingReserveMb?: number | undefined;
  probeEnv?: Partial<ProbeEnv> | undefined;
  nowFn?: (() => number) | undefined;
}

const BYTES_PER_MB = 1024 * 1024;
export const CONSTRAINED_PROFILE_CAP_MB = 512;

export function validateMemoryConfig(mode: MemoryProfileMode, userCapMb?: number): void {
  if (mode !== 'constrained' && mode !== 'auto' && mode !== 'capped') {
    throw new ConfigurationError(`Unsupported memory mode "${String(mode)}".`);
  }
  if (mode === 'capped') {
    if (
      typeof userCapMb !== 'number' ||
      !Number.isInteger(userCapMb) ||
      userCapMb < MIN_MEMORY_CAP_MB
    ) {
      throw new ConfigurationError(
        `memory.userCapMb must be an integer >= ${MIN_MEMORY_CAP_MB} MB when memory.mode is "capped".`
      );
    }
  }
}

export function computeWorkerHeapLimitTargetMb(
  effectiveStartupCapMb: number,
  desiredMode: StorageMode
): number {
  const gitReserve =
    desiredMode === 'local-git'
      ? Math.max(96, Math.min(256, Math.round(effectiveStartupCapMb * 0.18)))
      : 0;
  const nativeReserve = Math.min(180, Math.max(96, Math.round(effectiveStartupCapMb * 0.22)));
  const raw = effectiveStartupCapMb - gitReserve - nativeReserve;
  return Math.max(192, Math.min(raw, 16384));
}

function computePartitions(
  effectiveCeilingMb: number,
  desiredMode: StorageMode
): MemoryPartitionBudgets {
  const workingTargetMb = Math.floor(effectiveCeilingMb * 0.84);
  const gitReserveMb =
    desiredMode === 'local-git'
      ? Math.max(96, Math.min(256, Math.round(effectiveCeilingMb * 0.18)))
      : 0;
  const baselineMb = Math.min(256, Math.max(96, Math.round(effectiveCeilingMb * 0.25)));
  const buffersMb = Math.max(24, Math.min(128, Math.round(effectiveCeilingMb * 0.16)));

  const remainingForCacheAndMeta = Math.max(
    16,
    workingTargetMb - baselineMb - gitReserveMb - buffersMb
  );
  const cacheMb = Math.max(8, Math.floor(remainingForCacheAndMeta * 0.74));
  const metadataMb = Math.max(4, remainingForCacheAndMeta - cacheMb);

  const packBase = Math.max(16, gitReserveMb > 0 ? gitReserveMb : 64);
  return {
    baselineMb,
    gitReserveMb,
    buffersMb,
    cacheMb,
    metadataMb,
    workingTargetMb,
    gitPackWindowMemoryMb: Math.max(16, Math.floor(packBase * 0.35)),
    gitPackSizeLimitMb: Math.max(32, Math.floor(packBase * 0.5)),
    gitDeltaBaseCacheLimitMb: Math.max(16, Math.floor(packBase * 0.25)),
  };
}

/**
 * Self-inspecting adaptive memory planner implementing default 512 MB `constrained` mode,
 * `auto` OS/cgroup headroom scaling, and `capped` user ceiling with shared-service downward
 * clamping, immediate shrinkage, and cooldown hysteresis on expansion.
 */
export class MemoryPlanner {
  private mode: MemoryProfileMode;
  private userCapMb?: number | undefined;
  private desiredMode: StorageMode;
  private readonly expansionCooldownMs: number;
  private readonly expansionStepThresholdMb: number;
  private readonly fixedReserveOverrideMb?: number | undefined;
  private readonly probeEnv: Partial<ProbeEnv>;
  private readonly nowFn: () => number;

  private currentEffectiveCeilingMb?: number | undefined;
  private expansionCandidateSinceMs?: number | undefined;
  private latestSnapshot?: MemoryPlanSnapshot | undefined;

  constructor(options: MemoryPlannerOptions = {}) {
    const mode = options.mode ?? 'constrained';
    validateMemoryConfig(mode, options.userCapMb);

    this.mode = mode;
    this.userCapMb = mode === 'capped' ? options.userCapMb : undefined;
    this.desiredMode = options.desiredMode ?? 'github-api';
    this.expansionCooldownMs = Math.max(0, options.expansionCooldownMs ?? 45_000);
    this.expansionStepThresholdMb = Math.max(1, options.expansionStepThresholdMb ?? 16);
    this.fixedReserveOverrideMb = options.osAndSiblingReserveMb;
    this.probeEnv = options.probeEnv ?? {};
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public configure(config: {
    mode: MemoryProfileMode;
    userCapMb?: number | undefined;
    desiredMode?: StorageMode | undefined;
  }): void {
    validateMemoryConfig(config.mode, config.userCapMb);
    this.mode = config.mode;
    this.userCapMb = config.mode === 'capped' ? config.userCapMb : undefined;
    if (config.desiredMode) {
      this.desiredMode = config.desiredMode;
    }
    // Reset expansion hysteresis on explicit operator config change.
    this.expansionCandidateSinceMs = undefined;
  }

  public getConfig(): {
    mode: MemoryProfileMode;
    userCapMb?: number | undefined;
    desiredMode: StorageMode;
  } {
    return {
      mode: this.mode,
      ...(this.userCapMb !== undefined ? { userCapMb: this.userCapMb } : {}),
      desiredMode: this.desiredMode,
    };
  }

  public getLatestSnapshot(): MemoryPlanSnapshot | undefined {
    return this.latestSnapshot;
  }

  public async refreshPlan(targets?: {
    documentLru?: DocumentLRU | undefined;
    tracker?: RepositoryStateTracker | undefined;
  }): Promise<MemoryPlanSnapshot> {
    const sample = await sampleMemoryHeadroom(this.probeEnv);
    const now = this.nowFn();

    const profileCapMb =
      this.mode === 'constrained'
        ? CONSTRAINED_PROFILE_CAP_MB
        : this.mode === 'capped'
          ? this.userCapMb!
          : sample.hardwareCeilingMb;

    const osAndSiblingReserveMb =
      this.fixedReserveOverrideMb ??
      Math.max(48, Math.min(256, Math.round(sample.hardwareCeilingMb * 0.12)));

    const hostShareMb =
      sample.selfRssMb + Math.max(0, sample.availableHeadroomMb - osAndSiblingReserveMb);

    const rawTargetCeilingMb = Math.max(
      MIN_MEMORY_CAP_MB,
      Math.min(profileCapMb, sample.hardwareCeilingMb, hostShareMb)
    );

    let shrunkImmediately = false;
    let expansionCooldownActive = false;

    if (this.currentEffectiveCeilingMb === undefined) {
      this.currentEffectiveCeilingMb = rawTargetCeilingMb;
    } else if (rawTargetCeilingMb < this.currentEffectiveCeilingMb) {
      // Immediate shrink when sibling contention or config shrinks available ceiling.
      this.currentEffectiveCeilingMb = rawTargetCeilingMb;
      this.expansionCandidateSinceMs = undefined;
      shrunkImmediately = true;
    } else if (
      rawTargetCeilingMb - this.currentEffectiveCeilingMb >=
      this.expansionStepThresholdMb
    ) {
      if (this.expansionCandidateSinceMs === undefined) {
        this.expansionCandidateSinceMs = now;
        expansionCooldownActive = this.expansionCooldownMs > 0;
      }
      if (now - this.expansionCandidateSinceMs >= this.expansionCooldownMs) {
        this.currentEffectiveCeilingMb = rawTargetCeilingMb;
        this.expansionCandidateSinceMs = undefined;
        expansionCooldownActive = false;
      } else {
        expansionCooldownActive = true;
      }
    } else {
      this.expansionCandidateSinceMs = undefined;
    }

    const effectiveCeilingMb = this.currentEffectiveCeilingMb;
    const desiredCeilingMb = Math.min(profileCapMb, sample.hardwareCeilingMb);
    const targetWorkerHeapMb = computeWorkerHeapLimitTargetMb(desiredCeilingMb, this.desiredMode);
    const restartRequired =
      sample.workerHeapLimitMb > 0 &&
      targetWorkerHeapMb > Math.round(sample.workerHeapLimitMb * 1.05);

    const partitions = computePartitions(effectiveCeilingMb, this.desiredMode);

    if (targets?.documentLru) {
      targets.documentLru.resize(partitions.cacheMb * BYTES_PER_MB, false);
    }
    if (targets?.tracker) {
      targets.tracker.resizeMetadataBudget(partitions.metadataMb * BYTES_PER_MB);
    }

    const snapshot: MemoryPlanSnapshot = {
      profile: this.mode,
      ...(this.userCapMb !== undefined ? { userCapMb: this.userCapMb } : {}),
      desiredMode: this.desiredMode,
      profileCapMb,
      hardwareCeilingMb: sample.hardwareCeilingMb,
      availableHeadroomMb: sample.availableHeadroomMb,
      osAndSiblingReserveMb,
      hostShareMb,
      rawTargetCeilingMb,
      effectiveCeilingMb,
      workerHeapLimitMb: sample.workerHeapLimitMb,
      targetWorkerHeapMb,
      restartRequired,
      shrunkImmediately,
      expansionCooldownActive,
      partitions,
      sample,
    };

    this.latestSnapshot = snapshot;
    return snapshot;
  }

  /**
   * Returns Git CLI `-c` memory flags bounded to the current effective ceiling.
   */
  public getGitCliFlags(): string[] {
    const ceilingMb = this.latestSnapshot?.effectiveCeilingMb ?? CONSTRAINED_PROFILE_CAP_MB;
    const partitions = this.latestSnapshot?.partitions ?? computePartitions(ceilingMb, 'local-git');

    const flags = [
      '-c',
      `pack.windowMemory=${partitions.gitPackWindowMemoryMb}m`,
      '-c',
      `pack.packSizeLimit=${partitions.gitPackSizeLimitMb}m`,
      '-c',
      `core.deltaBaseCacheLimit=${partitions.gitDeltaBaseCacheLimitMb}m`,
    ];

    if (ceilingMb <= 768) {
      flags.push('-c', 'pack.threads=1');
    }

    return flags;
  }
}
