import type { FastifyInstance } from 'fastify';
import {
  ConfigurationError,
  validateMemoryConfig,
  validateRepoSettings,
  ValidationError,
  type MemoryProfileMode,
  type RepoSettingsFile,
} from '@gitdb/core';
import { authenticateAdminRequest } from '../middleware/auth.js';
import type { GitDBServerRuntime } from '../runtime.js';
import type { MetricsRegistry } from '../lifecycle/metrics.js';

/**
 * Registers Admin system memory, general settings, cache controls, storage status,
 * sync, metrics, and redacted log routes (`/admin/*`).
 */
export function registerAdminSystemRoutes(
  app: FastifyInstance,
  runtime: GitDBServerRuntime,
  metrics?: MetricsRegistry
): void {
  app.get('/admin/system/memory', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    const { plan, watchdog } = await runtime.getMemoryStatus();
    return {
      profile: plan.profile,
      userCapMb: plan.userCapMb ?? null,
      hardwareCeilingMb: plan.hardwareCeilingMb,
      availableHeadroomMb: plan.availableHeadroomMb,
      effectiveCeilingMb: plan.effectiveCeilingMb,
      restartRequired: plan.restartRequired,
      workerHeapLimitMb: plan.workerHeapLimitMb,
      targetWorkerHeapMb: plan.targetWorkerHeapMb,
      currentUsage: {
        rssMb: plan.sample.selfRssMb,
        heapUsedMb: plan.sample.heapUsedMb,
        externalMb: plan.sample.externalMb,
        arrayBuffersMb: plan.sample.arrayBuffersMb,
      },
      partitions: plan.partitions,
      pressure: {
        level: watchdog.level,
        rssRatio: watchdog.rssRatio,
        pressureEvictionsTotal: watchdog.pressureEvictionsTotal,
        shedNonEssentialReads: watchdog.shedNonEssentialReads,
      },
    };
  });

  app.put('/admin/settings/memory', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();

    const body = (req.body ?? {}) as { mode?: unknown; userCapMb?: unknown };
    const mode = body.mode as MemoryProfileMode;
    const userCapMb = typeof body.userCapMb === 'number' ? body.userCapMb : undefined;

    try {
      validateMemoryConfig(mode, userCapMb);
    } catch (err) {
      if (err instanceof ConfigurationError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }

    const current = runtime.getSettings();
    const updatedSettings: RepoSettingsFile = {
      ...current,
      memory: {
        mode,
        ...(mode === 'capped' && userCapMb !== undefined ? { userCapMb } : {}),
      },
    };

    const saved = await runtime.updateSettings(updatedSettings);
    const { plan } = await runtime.getMemoryStatus();

    runtime.recordLog(
      'info',
      `Updated memory settings: mode=${saved.memory.mode}${saved.memory.userCapMb ? ` userCapMb=${saved.memory.userCapMb}` : ''}`
    );

    return {
      settings: saved,
      restartRequired: plan.restartRequired,
      effectiveCeilingMb: plan.effectiveCeilingMb,
      targetWorkerHeapMb: plan.targetWorkerHeapMb,
      partitions: plan.partitions,
    };
  });

  app.get('/admin/settings', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    return {
      settings: runtime.getSettings(),
      repoConfig: runtime.getRepoConfig(),
    };
  });

  app.put('/admin/settings/general', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();

    const mergedRaw = {
      ...runtime.getSettings(),
      ...(typeof req.body === 'object' && req.body !== null ? req.body : {}),
    };

    let validated: RepoSettingsFile;
    try {
      validated = validateRepoSettings(mergedRaw);
    } catch (err) {
      if (err instanceof ConfigurationError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }

    const saved = await runtime.updateSettings(validated);
    runtime.recordLog('info', 'Updated general repository settings in .gitdb/settings.json.');
    return { settings: saved };
  });

  app.post('/admin/cache/flush', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    const evicted = runtime.cache.invalidateScope();
    runtime.recordLog('info', `Flushed document cache (${evicted} entries removed).`);
    return { ok: true, clearedEntries: evicted };
  });

  app.get<{ Querystring: { format?: string | undefined } }>(
    '/admin/metrics',
    async (req, reply) => {
      authenticateAdminRequest(req, runtime.adminAuth, false);
      if (metrics && req.query.format === 'prometheus') {
        reply.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
        return reply.send(await metrics.toPrometheusText(runtime));
      }
      if (metrics) {
        return metrics.buildJsonSnapshot(runtime);
      }
      const memory = await runtime.getMemoryStatus();
      return {
        lifecycleState: runtime.getLifecycleState(),
        scheduler: runtime.scheduler.getMetrics(),
        cache: runtime.lru.getStats(),
        metadata: runtime.getTracker()?.getStats() ?? null,
        coordinator: runtime.coordinator.getStats(),
        memory: memory.plan,
        watchdog: memory.watchdog,
      };
    }
  );

  app.get('/admin/logs', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    return {
      logs: runtime.getLogs(),
    };
  });
}
