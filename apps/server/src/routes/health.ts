import type { FastifyInstance } from 'fastify';
import type { GitDBServerRuntime } from '../runtime.js';

/**
 * Registers Kubernetes/Docker-compatible liveness and readiness probe endpoints.
 */
export function registerHealthRoutes(app: FastifyInstance, runtime: GitDBServerRuntime): void {
  app.get('/health/live', () => {
    return {
      status: 'alive',
      uptimeSec: Math.floor(process.uptime()),
    };
  });

  app.get('/health/ready', (_req, reply) => {
    const readiness = runtime.getReadinessSummary();
    if (readiness.lifecycleState !== 'ready') {
      return reply.status(503).send(readiness);
    }
    return reply.status(200).send(readiness);
  });
}
