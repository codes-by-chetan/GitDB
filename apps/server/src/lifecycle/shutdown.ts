import type { FastifyInstance } from 'fastify';
import type { GitDBServerRuntime } from '../runtime.js';
import type { MetricsRegistry } from './metrics.js';

export interface ShutdownResult {
  signal: string;
  clean: boolean;
  timedOut: boolean;
  exitCode: 0 | 1;
  durationMs: number;
}

export interface GracefulShutdownOptions {
  app: FastifyInstance;
  runtime: GitDBServerRuntime;
  metrics?: MetricsRegistry | undefined;
  shutdownDeadlineMs?: number | undefined;
  onBeforeClose?: (() => Promise<void>) | undefined;
}

/**
 * Coordinates idempotent once-only SIGTERM/SIGINT draining across Fastify HTTP transport,
 * `RepoCommitCoordinator`, background watchdogs, and optional Phase 4 pre-close flush hooks.
 */
export class GracefulShutdownCoordinator {
  private readonly app: FastifyInstance;
  private readonly runtime: GitDBServerRuntime;
  private readonly metrics?: MetricsRegistry | undefined;
  private readonly defaultDeadlineMs: number;
  private readonly onBeforeClose?: (() => Promise<void>) | undefined;
  private activePromise: Promise<ShutdownResult> | null = null;

  constructor(options: GracefulShutdownOptions) {
    this.app = options.app;
    this.runtime = options.runtime;
    this.metrics = options.metrics;
    this.defaultDeadlineMs = Math.max(50, options.shutdownDeadlineMs ?? 45_000);
    this.onBeforeClose = options.onBeforeClose;
  }

  public isDraining(): boolean {
    return this.activePromise !== null;
  }

  public shutdown(signal = 'SIGTERM'): Promise<ShutdownResult> {
    if (this.activePromise) {
      return this.activePromise;
    }

    this.activePromise = this.executeShutdown(signal);
    return this.activePromise;
  }

  private async executeShutdown(signal: string): Promise<ShutdownResult> {
    const startMs = Date.now();
    const deadlineMs = Math.min(
      this.defaultDeadlineMs,
      Math.max(50, this.runtime.getSettings().timeouts.shutdownGraceMs)
    );

    // 1. Mark draining immediately so /health/ready returns 503 and background intervals stop.
    this.runtime.markDraining();
    this.metrics?.setDraining(true);
    this.runtime.recordLog(
      'info',
      `Graceful shutdown initiated (${signal}), deadline=${deadlineMs}ms.`
    );

    let timedOut = false;
    let hookError = false;

    // 2. Drain in-flight commits bounded within the remaining shutdown window.
    const coordinatorDrained = await this.runtime.coordinator.beginDrain(deadlineMs);
    if (!coordinatorDrained) {
      timedOut = true;
    }

    // 3. Optional pre-close hook (reserved for Phase 4 local-git final push).
    if (this.onBeforeClose) {
      try {
        const remainingMs = Math.max(25, deadlineMs - (Date.now() - startMs));
        await Promise.race([
          this.onBeforeClose(),
          new Promise<void>((_resolve, reject) => {
            const t = setTimeout(() => reject(new Error('Pre-close hook timed out.')), remainingMs);
            t.unref();
          }),
        ]);
      } catch (err) {
        hookError = true;
        this.runtime.recordLog(
          'error',
          `Shutdown pre-close hook failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    // 4. Close HTTP listener cleanly within bounded deadline.
    try {
      const remainingHttpMs = Math.max(50, deadlineMs - (Date.now() - startMs));
      await Promise.race([
        this.app.close(),
        new Promise<void>((resolve) => {
          const t = setTimeout(() => {
            timedOut = true;
            resolve();
          }, remainingHttpMs);
          t.unref();
        }),
      ]);
    } catch {
      hookError = true;
    }

    const durationMs = Date.now() - startMs;
    this.metrics?.setDraining(true, durationMs);

    const clean = !timedOut && !hookError;
    return {
      signal,
      clean,
      timedOut,
      exitCode: clean ? 0 : 1,
      durationMs,
    };
  }
}
