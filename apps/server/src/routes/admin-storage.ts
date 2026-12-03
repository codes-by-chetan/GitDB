import type { FastifyInstance } from 'fastify';
import { NotFoundError } from '@gitdb/core';
import { authenticateAdminRequest } from '../middleware/auth.js';
import type { GitDBServerRuntime } from '../runtime.js';

/**
 * Registers Phase 4 Admin Storage Engine preflight, activation/deactivation jobs, and status endpoints.
 */
export function registerAdminStorageRoutes(
  app: FastifyInstance,
  runtime: GitDBServerRuntime
): void {
  app.get('/admin/storage/status', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    const readiness = runtime.getReadinessSummary();
    const smState = runtime.getModeStateMachine()?.getState();
    const syncCoordinator = runtime.getSyncCoordinator();

    return {
      activeMode: runtime.getActiveStorageMode(),
      desiredMode: runtime.getSettings().desiredMode,
      state: smState?.state ?? 'api-ready',
      localGitAvailable: true,
      activeCloneDir: smState?.activeCloneDir ?? null,
      activeJob: smState?.activeJob ?? null,
      repository: readiness.repository,
      branch: readiness.branch,
      sync: syncCoordinator?.getStatus() ?? runtime.getTracker()?.getStats() ?? null,
    };
  });

  const handlePreflight = async () => runtime.runLocalGitPreflight();

  app.post('/admin/storage/preflight', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    return handlePreflight();
  });

  app.post('/admin/storage/local-git/preflight', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    return handlePreflight();
  });

  app.post('/admin/storage/activate', (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    const job = runtime.startLocalGitActivation();
    return reply.status(202).send(job);
  });

  app.post('/admin/storage/local-git/activate', (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    const job = runtime.startLocalGitActivation();
    return reply.status(202).send(job);
  });

  app.post('/admin/storage/deactivate', (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    const body = (req.body ?? {}) as { removeCloneWorkspace?: boolean | undefined };
    const job = runtime.startLocalGitDeactivation(Boolean(body.removeCloneWorkspace));
    return reply.status(202).send(job);
  });

  app.post('/admin/storage/local-git/deactivate', (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    const body = (req.body ?? {}) as { removeCloneWorkspace?: boolean | undefined };
    const job = runtime.startLocalGitDeactivation(Boolean(body.removeCloneWorkspace));
    return reply.status(202).send(job);
  });

  app.get<{ Params: { jobId: string } }>('/admin/storage/jobs/:jobId', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    const job = runtime.getModeStateMachine()?.getJob(req.params.jobId);
    if (!job) {
      throw new NotFoundError(`Storage transition job "${req.params.jobId}" was not found.`);
    }
    return job;
  });
}
