import type { DocumentLRU } from '../cache/document-lru.js';
import type { RepositoryStateTracker } from '../repository-state/tracker.js';
import type { MemoryPlanner, MemoryPlanSnapshot } from './planner.js';

export type MemoryPressureLevel = 'normal' | 'soft' | 'critical';

export interface MemoryWatchdogSnapshot {
  level: MemoryPressureLevel;
  rssRatio: number;
  selfRssMb: number;
  effectiveCeilingMb: number;
  pressureEvictionsTotal: number;
  shedNonEssentialReads: boolean;
  pauseBackgroundSync: boolean;
  deferHeavyGitJobs: boolean;
  plan: MemoryPlanSnapshot;
}

export interface MemoryWatchdogOptions {
  planner: MemoryPlanner;
  documentLru?: DocumentLRU | undefined;
  tracker?: RepositoryStateTracker | undefined;
  softThresholdRatio?: number | undefined;
  criticalThresholdRatio?: number | undefined;
  onPressureTransition?:
    | ((prev: MemoryPressureLevel, next: MemoryPressureLevel, snap: MemoryWatchdogSnapshot) => void)
    | undefined;
}

/**
 * Periodically samples process RSS against `MemoryPlanner.effectiveCeilingMb` and trims caches,
 * pauses background tree sync, defers heavy git spawns, and sheds non-essential reads before OOM.
 */
export class MemoryWatchdog {
  private readonly planner: MemoryPlanner;
  private readonly documentLru?: DocumentLRU | undefined;
  private tracker?: RepositoryStateTracker | undefined;
  private readonly softRatio: number;
  private readonly criticalRatio: number;
  private readonly onTransition?:
    | ((prev: MemoryPressureLevel, next: MemoryPressureLevel, snap: MemoryWatchdogSnapshot) => void)
    | undefined;

  private level: MemoryPressureLevel = 'normal';
  private pressureEvictionsTotal = 0;
  private latestSnapshot?: MemoryWatchdogSnapshot | undefined;
  private timer?: ReturnType<typeof setInterval> | undefined;

  constructor(options: MemoryWatchdogOptions) {
    this.planner = options.planner;
    this.documentLru = options.documentLru;
    this.tracker = options.tracker;
    this.softRatio = options.softThresholdRatio ?? 0.85;
    this.criticalRatio = options.criticalThresholdRatio ?? 0.92;
    this.onTransition = options.onPressureTransition;
  }

  public start(intervalMs = 1500): void {
    if (this.timer) return;
    this.timer = setInterval(
      () => {
        void this.evaluateNow().catch(() => {
          // Never allow background timer failure to crash worker.
        });
      },
      Math.max(250, intervalMs)
    );
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  public setTracker(tracker: RepositoryStateTracker | undefined): void {
    this.tracker = tracker;
  }

  public getLevel(): MemoryPressureLevel {
    return this.level;
  }

  public getLatestSnapshot(): MemoryWatchdogSnapshot | undefined {
    return this.latestSnapshot;
  }

  public shouldShedNonEssentialRead(): boolean {
    return this.level === 'critical';
  }

  public shouldPauseBackgroundSync(): boolean {
    return this.level === 'soft' || this.level === 'critical';
  }

  public shouldDeferGitProcess(): boolean {
    return this.level === 'critical';
  }

  public async evaluateNow(): Promise<MemoryWatchdogSnapshot> {
    const plan = await this.planner.refreshPlan({
      documentLru: this.documentLru,
      tracker: this.tracker,
    });

    const ratio = plan.sample.selfRssMb / Math.max(1, plan.effectiveCeilingMb);
    const nextLevel: MemoryPressureLevel =
      ratio >= this.criticalRatio ? 'critical' : ratio >= this.softRatio ? 'soft' : 'normal';

    if (nextLevel === 'soft') {
      if (this.documentLru) {
        const stats = this.documentLru.getStats();
        const target = Math.floor(stats.currentBytes * 0.7);
        this.pressureEvictionsTotal += this.documentLru.resize(target, true);
        // Restore configured ceiling so future entries don't stay locked at 70%.
        this.documentLru.resize(plan.partitions.cacheMb * 1024 * 1024, true);
      }
      if (this.tracker) {
        this.pressureEvictionsTotal += this.tracker.trimToRatio(0.7);
      }
    } else if (nextLevel === 'critical') {
      if (this.documentLru) {
        const stats = this.documentLru.getStats();
        const target = Math.floor(stats.currentBytes * 0.25);
        this.pressureEvictionsTotal += this.documentLru.resize(target, true);
        this.documentLru.resize(plan.partitions.cacheMb * 1024 * 1024, true);
      }
      if (this.tracker) {
        this.pressureEvictionsTotal += this.tracker.trimToRatio(0.25);
      }
    }

    const prevLevel = this.level;
    this.level = nextLevel;

    const snapshot: MemoryWatchdogSnapshot = {
      level: nextLevel,
      rssRatio: Number(ratio.toFixed(4)),
      selfRssMb: plan.sample.selfRssMb,
      effectiveCeilingMb: plan.effectiveCeilingMb,
      pressureEvictionsTotal: this.pressureEvictionsTotal,
      shedNonEssentialReads: this.shouldShedNonEssentialRead(),
      pauseBackgroundSync: this.shouldPauseBackgroundSync(),
      deferHeavyGitJobs: this.shouldDeferGitProcess(),
      plan,
    };

    this.latestSnapshot = snapshot;
    if (prevLevel !== nextLevel) {
      this.onTransition?.(prevLevel, nextLevel, snapshot);
    }

    return snapshot;
  }
}
