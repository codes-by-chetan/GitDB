import { describe, expect, it } from 'vitest';
import { createGitDBApp } from '../../apps/server/src/app.js';
import { GracefulShutdownCoordinator } from '../../apps/server/src/lifecycle/shutdown.js';

describe('GracefulShutdownCoordinator (SIGTERM / SIGINT drain)', () => {
  it('marks /health/ready 503 immediately, coalesces duplicate signals, and waits for active commits', async () => {
    const { app, runtime, metrics } = createGitDBApp();
    let commitResolved = false;

    // Enqueue a slow in-flight repository commit BEFORE initiating shutdown.
    const slowCommitPromise = runtime.coordinator.runExclusive(async () => {
      await new Promise((r) => setTimeout(r, 80));
      commitResolved = true;
      return 'committed';
    });

    const coordinator = new GracefulShutdownCoordinator({
      app,
      runtime,
      metrics,
      shutdownDeadlineMs: 2000,
    });

    // Trigger rapid duplicate SIGTERM + SIGINT calls simultaneously.
    const p1 = coordinator.shutdown('SIGTERM');
    const p2 = coordinator.shutdown('SIGINT');
    expect(p1).toBe(p2);

    // Readiness immediately returns 503 during drain and new commits are rejected cleanly.
    const readyDuringDrain = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(readyDuringDrain.statusCode).toBe(503);
    expect(readyDuringDrain.json<{ lifecycleState: string }>().lifecycleState).toBe('draining');

    await expect(
      runtime.coordinator.runExclusive(() => Promise.resolve('blocked'))
    ).rejects.toMatchObject({ httpStatus: 503 });

    const promText = await metrics.toPrometheusText(runtime);
    expect(promText).toContain('server_draining 1');

    const [res, commitVal] = await Promise.all([p1, slowCommitPromise]);
    expect(commitVal).toBe('committed');
    expect(commitResolved).toBe(true);
    expect(res.clean).toBe(true);
    expect(res.timedOut).toBe(false);
    expect(res.exitCode).toBe(0);
  });

  it('returns exitCode 1 if bounded drain deadline expires before commit finishes', async () => {
    const { app, runtime, metrics } = createGitDBApp();

    // Intentionally block coordinator longer than shutdownDeadlineMs (60 ms).
    let releaseStuck!: () => void;
    const stuckPromise = runtime.coordinator.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          releaseStuck = resolve;
        })
    );

    const coordinator = new GracefulShutdownCoordinator({
      app,
      runtime,
      metrics,
      shutdownDeadlineMs: 60,
    });

    const result = await coordinator.shutdown('SIGTERM');
    expect(result.timedOut).toBe(true);
    expect(result.clean).toBe(false);
    expect(result.exitCode).toBe(1);

    releaseStuck();
    await stuckPromise;
  });
});
