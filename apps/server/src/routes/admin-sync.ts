import type { FastifyInstance } from 'fastify';
import { ConfigurationError, ValidationError } from '@gitdb/core';
import { authenticateAdminRequest } from '../middleware/auth.js';
import type { GitDBServerRuntime } from '../runtime.js';

/**
 * Registers Admin Sync Manager endpoints covering both `local-git` fetch/push reconciliation
 * and `github-api` hierarchical metadata reconciliation.
 */
export function registerAdminSyncRoutes(app: FastifyInstance, runtime: GitDBServerRuntime): void {
  app.get('/admin/sync/status', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    const activeMode = runtime.getActiveStorageMode();
    return {
      activeMode,
      localGit: runtime.getSyncCoordinator()?.getStatus() ?? null,
      remoteTracker: runtime.getTracker()?.getStats() ?? null,
    };
  });

  app.post('/admin/sync/fetch', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    try {
      return await runtime.syncFetchNow();
    } catch (err) {
      if (err instanceof ConfigurationError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }
  });

  app.post('/admin/sync/push', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    try {
      return await runtime.syncPushNow();
    } catch (err) {
      if (err instanceof ConfigurationError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }
  });

  app.post('/admin/sync/reconcile', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    if (runtime.getSyncCoordinator()) {
      return runtime.syncFetchNow();
    }
    const tracker = runtime.getTracker();
    if (!tracker) {
      return { changed: false, skipped: true };
    }
    return tracker.reconcileWithRemote();
  });
}
