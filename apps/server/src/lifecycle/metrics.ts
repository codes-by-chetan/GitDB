import type { GitDBServerRuntime } from '../runtime.js';

export interface HttpMetricBuckets {
  total: number;
  byRouteStatus: Record<string, number>;
  latencySumMs: number;
  latencyCount: number;
  latencyHistogram: {
    le25ms: number;
    le100ms: number;
    le500ms: number;
    le2000ms: number;
    gt2000ms: number;
  };
}

/**
 * Dependency-free Section 19 observability registry tracking HTTP traffic, GitHub API quota,
 * cache & metadata footprint, RSS/headroom pressure, commit state, and drain status.
 */
export class MetricsRegistry {
  private readonly requestsByRouteStatus = new Map<string, number>();
  private requestsTotal = 0;
  private latencySumMs = 0;
  private latencyCount = 0;
  private le25ms = 0;
  private le100ms = 0;
  private le500ms = 0;
  private le2000ms = 0;
  private gt2000ms = 0;

  private writeConflictsTotal = 0;
  private serverDraining = false;
  private lastShutdownDurationMs = 0;

  public recordHttpRequest(
    method: string,
    route: string,
    statusCode: number,
    durationMs: number
  ): void {
    this.requestsTotal++;
    const key = `${method} ${route} ${statusCode}`;
    this.requestsByRouteStatus.set(key, (this.requestsByRouteStatus.get(key) ?? 0) + 1);

    if (this.requestsByRouteStatus.size > 512) {
      const oldest = this.requestsByRouteStatus.keys().next().value;
      if (oldest !== undefined) this.requestsByRouteStatus.delete(oldest);
    }

    const cleanMs = Math.max(0, durationMs);
    this.latencySumMs += cleanMs;
    this.latencyCount++;
    if (cleanMs <= 25) this.le25ms++;
    else if (cleanMs <= 100) this.le100ms++;
    else if (cleanMs <= 500) this.le500ms++;
    else if (cleanMs <= 2000) this.le2000ms++;
    else this.gt2000ms++;

    if (statusCode === 409 || statusCode === 412) {
      this.writeConflictsTotal++;
    }
  }

  public setDraining(draining: boolean, shutdownDurationMs?: number): void {
    this.serverDraining = draining;
    if (shutdownDurationMs !== undefined) {
      this.lastShutdownDurationMs = Math.max(0, Math.round(shutdownDurationMs));
    }
  }

  public async buildJsonSnapshot(runtime: GitDBServerRuntime): Promise<Record<string, unknown>> {
    const memory = await runtime.getMemoryStatus();
    const scheduler = runtime.scheduler.getMetrics();
    const cache = runtime.lru.getStats();
    const tracker = runtime.getTracker()?.getStats() ?? null;
    const coordinator = runtime.coordinator.getStats();
    const localGitSync = runtime.getSyncCoordinator()?.getStatus() ?? null;

    return {
      lifecycleState: runtime.getLifecycleState(),
      activeMode: runtime.getActiveStorageMode(),
      http: {
        total: this.requestsTotal,
        byRouteStatus: Object.fromEntries(this.requestsByRouteStatus.entries()),
        latencySumMs: Number(this.latencySumMs.toFixed(2)),
        latencyCount: this.latencyCount,
        latencyHistogram: {
          le25ms: this.le25ms,
          le100ms: this.le100ms,
          le500ms: this.le500ms,
          le2000ms: this.le2000ms,
          gt2000ms: this.gt2000ms,
        },
      } satisfies HttpMetricBuckets,
      scheduler,
      cache,
      metadata: tracker,
      coordinator,
      writes: {
        inFlight: coordinator.inFlight ? 1 : 0,
        queueLength: coordinator.queueLength,
        conflictsTotal: this.writeConflictsTotal,
      },
      lifecycle: {
        draining: this.serverDraining,
        lastShutdownDurationMs: this.lastShutdownDurationMs,
      },
      localGitSync,
      memory: memory.plan,
      watchdog: memory.watchdog,
    };
  }

  public async toPrometheusText(runtime: GitDBServerRuntime): Promise<string> {
    const memory = await runtime.getMemoryStatus();
    const scheduler = runtime.scheduler.getMetrics();
    const cache = runtime.lru.getStats();
    const tracker = runtime.getTracker()?.getStats();
    const coordinator = runtime.coordinator.getStats();
    const sync = runtime.getSyncCoordinator()?.getStatus();

    const mb = 1024 * 1024;
    const lines = [
      '# HELP gitdb_requests_total Total HTTP requests handled',
      '# TYPE gitdb_requests_total counter',
      `gitdb_requests_total ${this.requestsTotal}`,
      '# HELP github_requests_total Total GitHub API requests scheduled',
      '# TYPE github_requests_total counter',
      `github_requests_total ${scheduler.requestsTotal}`,
      '# HELP github_retries_total Total GitHub API read retries',
      '# TYPE github_retries_total counter',
      `github_retries_total ${scheduler.retriesTotal}`,
      '# HELP github_rate_remaining Remaining primary GitHub API quota',
      '# TYPE github_rate_remaining gauge',
      `github_rate_remaining ${scheduler.quota.remaining ?? -1}`,
      '# HELP github_secondary_throttles_total Total secondary throttle events observed',
      '# TYPE github_secondary_throttles_total counter',
      `github_secondary_throttles_total ${scheduler.quota.secondaryThrottlesTotal}`,
      '# HELP cache_hits_total Clean document cache hits',
      '# TYPE cache_hits_total counter',
      `cache_hits_total ${cache.hits}`,
      '# HELP cache_misses_total Clean document cache misses',
      '# TYPE cache_misses_total counter',
      `cache_misses_total ${cache.misses}`,
      '# HELP cache_evictions_total Clean document cache evictions',
      '# TYPE cache_evictions_total counter',
      `cache_evictions_total ${cache.evictions}`,
      '# HELP cache_buffer_bytes Bytes used by Buffer-backed DocumentLRU',
      '# TYPE cache_buffer_bytes gauge',
      `cache_buffer_bytes ${cache.currentBytes}`,
      '# HELP metadata_index_bytes Bytes used by BoundedMetadataIndex',
      '# TYPE metadata_index_bytes gauge',
      `metadata_index_bytes ${tracker?.index.bytes ?? 0}`,
      '# HELP process_rss_bytes Process resident set size in bytes',
      '# TYPE process_rss_bytes gauge',
      `process_rss_bytes ${memory.plan.sample.selfRssMb * mb}`,
      '# HELP v8_heap_used_bytes V8 heap used in bytes',
      '# TYPE v8_heap_used_bytes gauge',
      `v8_heap_used_bytes ${memory.plan.sample.heapUsedMb * mb}`,
      '# HELP v8_heap_limit_bytes V8 heap limit in bytes',
      '# TYPE v8_heap_limit_bytes gauge',
      `v8_heap_limit_bytes ${memory.plan.workerHeapLimitMb * mb}`,
      '# HELP memory_effective_cap_bytes Effective shared-service memory cap in bytes',
      '# TYPE memory_effective_cap_bytes gauge',
      `memory_effective_cap_bytes ${memory.plan.effectiveCeilingMb * mb}`,
      '# HELP system_available_headroom_bytes Detected available host/cgroup memory headroom in bytes',
      '# TYPE system_available_headroom_bytes gauge',
      `system_available_headroom_bytes ${memory.plan.availableHeadroomMb * mb}`,
      '# HELP memory_pressure_evictions_total Watchdog-triggered memory pressure evictions',
      '# TYPE memory_pressure_evictions_total counter',
      `memory_pressure_evictions_total ${memory.watchdog.pressureEvictionsTotal}`,
      '# HELP writes_in_flight Current commit coordinator in-flight state',
      '# TYPE writes_in_flight gauge',
      `writes_in_flight ${coordinator.inFlight ? 1 : 0}`,
      '# HELP write_conflicts_total Total 409/412 optimistic/upstream write conflicts',
      '# TYPE write_conflicts_total counter',
      `write_conflicts_total ${this.writeConflictsTotal}`,
      '# HELP server_draining Server draining status (1=draining, 0=active)',
      '# TYPE server_draining gauge',
      `server_draining ${this.serverDraining ? 1 : 0}`,
      '# HELP pending_commits Unpushed commits in local-git mode',
      '# TYPE pending_commits gauge',
      `pending_commits ${sync?.pendingCommits ?? 0}`,
      '# HELP sync_errors_total Local-git sync errors observed',
      '# TYPE sync_errors_total counter',
      `sync_errors_total ${sync?.syncErrorsTotal ?? 0}`,
      '# HELP disk_free_bytes Observed free disk bytes for local-git workspace',
      '# TYPE disk_free_bytes gauge',
      `disk_free_bytes ${sync?.diskFreeBytes ?? -1}`,
      '# HELP final_sync_success Whether SIGTERM final push completed cleanly (1=yes, 0=no)',
      '# TYPE final_sync_success gauge',
      `final_sync_success ${sync?.finalSyncSuccess === false ? 0 : 1}`,
    ];

    return `${lines.join('\n')}\n`;
  }
}
