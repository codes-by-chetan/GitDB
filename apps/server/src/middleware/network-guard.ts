import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { IpRuleScope } from '@gitdb/core';
import type { GitDBServerRuntime } from '../runtime.js';

const RESOLVED_IP_SYMBOL = Symbol('gitdb_resolved_client_ip');

export function resolveRequestClientIp(req: FastifyRequest, runtime: GitDBServerRuntime): string {
  const existing = (req as unknown as Record<symbol, string | undefined>)[RESOLVED_IP_SYMBOL];
  if (existing !== undefined) {
    return existing;
  }

  const resolved =
    runtime.networkAcl.resolveClientIp(
      req.socket?.remoteAddress ?? req.ip,
      req.headers['x-forwarded-for']
    )?.ip ??
    req.ip ??
    'unknown';

  (req as unknown as Record<symbol, string>)[RESOLVED_IP_SYMBOL] = resolved;
  return resolved;
}

function classifyNetworkSurface(pathOnly: string): Exclude<IpRuleScope, 'all'> | null {
  if (pathOnly === '/health/live') {
    return null;
  }
  if (pathOnly.startsWith('/admin/') || pathOnly === '/admin') {
    return 'admin-ui';
  }
  if (
    pathOnly.startsWith('/api/') ||
    pathOnly === '/api' ||
    pathOnly === '/metrics' ||
    pathOnly === '/health/ready'
  ) {
    return 'data-api';
  }
  return null;
}

/**
 * Registers Fastify `onRequest` edge enforcement for IP whitelisting and anti-spoof proxy resolution.
 */
export function registerNetworkAccessHook(app: FastifyInstance, runtime: GitDBServerRuntime): void {
  app.addHook('onRequest', (req: FastifyRequest, reply: FastifyReply, done) => {
    const clientIp = resolveRequestClientIp(req, runtime);
    const pathOnly = req.url.split('?')[0] ?? req.url;
    const surface = classifyNetworkSurface(pathOnly);
    if (!surface) {
      done();
      return;
    }

    const decision = runtime.networkAcl.isIpAllowed(clientIp, surface);
    if (!decision.allowed) {
      runtime.recordLog(
        'warn',
        `Blocked ${surface} request from non-allowlisted IP (${clientIp}) to ${pathOnly}`
      );
      void reply.status(403).send({
        error: {
          code: 'IP_NOT_ALLOWLISTED',
          message:
            'Client IP address is not permitted by repository network access control policy.',
          retryable: false,
        },
      });
      return;
    }

    done();
  });
}
