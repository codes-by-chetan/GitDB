import type { FastifyInstance } from 'fastify';
import {
  ValidationError,
  type DbPrivilege,
  type DbRoleAssignment,
  type IpRuleScope,
  type NetworkAclMode,
} from '@gitdb/core';
import { authenticateAdminRequest } from '../middleware/auth.js';
import { resolveRequestClientIp } from '../middleware/network-guard.js';
import type { GitDBServerRuntime } from '../runtime.js';

function assertObjectBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

/**
 * Registers Admin security & network IP allowlist management endpoints (`/admin/security/network*`).
 */
export function registerAdminSecurityRoutes(
  app: FastifyInstance,
  runtime: GitDBServerRuntime
): void {
  app.get('/admin/security/network', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    const policy = runtime.getNetworkSecurityPolicy();
    return {
      ...policy,
      detectedClientIp: resolveRequestClientIp(req, runtime),
      bypassEnvActive: runtime.networkAcl.isBypassActive(),
    };
  });

  app.post('/admin/security/network/rules', async (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const body = assertObjectBody(req.body);
    if (typeof body['cidr'] !== 'string' || !body['cidr'].trim()) {
      throw new ValidationError('cidr must be a non-empty string.');
    }

    const updated = await runtime.addNetworkRule({
      cidr: body['cidr'],
      ...(typeof body['comment'] === 'string' ? { comment: body['comment'] } : {}),
      ...(typeof body['scope'] === 'string' ? { scope: body['scope'] as IpRuleScope } : {}),
      ...(typeof body['enabled'] === 'boolean' ? { enabled: body['enabled'] } : {}),
      ...(typeof body['expiresAt'] === 'string' ? { expiresAt: body['expiresAt'] } : {}),
    });

    runtime.recordLog('info', `Added IP allowlist rule (${body['cidr']})`);
    return reply.status(201).send({
      ...updated,
      detectedClientIp: resolveRequestClientIp(req, runtime),
      bypassEnvActive: runtime.networkAcl.isBypassActive(),
    });
  });

  app.patch<{ Params: { id: string } }>('/admin/security/network/rules/:id', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const body = assertObjectBody(req.body);
    const callerIp = resolveRequestClientIp(req, runtime);

    const updated = await runtime.updateNetworkRule(
      req.params.id,
      {
        ...(typeof body['cidr'] === 'string' ? { cidr: body['cidr'] } : {}),
        ...(body['comment'] === null || typeof body['comment'] === 'string'
          ? { comment: body['comment'] }
          : {}),
        ...(typeof body['scope'] === 'string' ? { scope: body['scope'] as IpRuleScope } : {}),
        ...(typeof body['enabled'] === 'boolean' ? { enabled: body['enabled'] } : {}),
        ...(body['expiresAt'] === null || typeof body['expiresAt'] === 'string'
          ? { expiresAt: body['expiresAt'] }
          : {}),
        ...(typeof body['confirmSelfLockout'] === 'boolean'
          ? { confirmSelfLockout: body['confirmSelfLockout'] }
          : {}),
      },
      callerIp
    );

    runtime.recordLog('info', `Updated IP allowlist rule ${req.params.id}`);
    return {
      ...updated,
      detectedClientIp: callerIp,
      bypassEnvActive: runtime.networkAcl.isBypassActive(),
    };
  });

  app.delete<{
    Params: { id: string };
    Querystring: { confirmSelfLockout?: string | undefined };
  }>('/admin/security/network/rules/:id', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const callerIp = resolveRequestClientIp(req, runtime);
    const body =
      typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const confirmSelfLockout =
      req.query.confirmSelfLockout === 'true' || body['confirmSelfLockout'] === true;

    const updated = await runtime.deleteNetworkRule(req.params.id, callerIp, confirmSelfLockout);
    runtime.recordLog('info', `Deleted IP allowlist rule ${req.params.id}`);
    return {
      ...updated,
      detectedClientIp: callerIp,
      bypassEnvActive: runtime.networkAcl.isBypassActive(),
    };
  });

  app.put('/admin/security/network/settings', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const body = assertObjectBody(req.body);
    const callerIp = resolveRequestClientIp(req, runtime);

    if (
      body['trustedProxyCidrs'] !== undefined &&
      (!Array.isArray(body['trustedProxyCidrs']) ||
        body['trustedProxyCidrs'].some((p) => typeof p !== 'string'))
    ) {
      throw new ValidationError('trustedProxyCidrs must be an array of CIDR strings.');
    }

    const updated = await runtime.updateNetworkSettings(
      {
        ...(typeof body['mode'] === 'string' ? { mode: body['mode'] as NetworkAclMode } : {}),
        ...(Array.isArray(body['trustedProxyCidrs'])
          ? { trustedProxyCidrs: body['trustedProxyCidrs'] as string[] }
          : {}),
        ...(typeof body['confirmSelfLockout'] === 'boolean'
          ? { confirmSelfLockout: body['confirmSelfLockout'] }
          : {}),
      },
      callerIp
    );

    runtime.recordLog('info', `Updated network ACL mode=${updated.mode}`);
    return {
      ...updated,
      detectedClientIp: callerIp,
      bypassEnvActive: runtime.networkAcl.isBypassActive(),
    };
  });

  // Database Users & Custom Roles (RBAC)
  app.get<{ Querystring: { authDatabase?: string | undefined } }>(
    '/admin/security/users',
    (req) => {
      authenticateAdminRequest(req, runtime.adminAuth, false);
      const authDatabase =
        typeof req.query.authDatabase === 'string' && req.query.authDatabase.trim()
          ? req.query.authDatabase.trim()
          : undefined;
      return {
        users: runtime.listDbUsers(authDatabase),
      };
    }
  );

  app.post('/admin/security/users', async (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const body = assertObjectBody(req.body);
    const created = await runtime.createDbUser({
      username: typeof body['username'] === 'string' ? body['username'] : '',
      password: typeof body['password'] === 'string' ? body['password'] : '',
      ...(typeof body['authDatabase'] === 'string' ? { authDatabase: body['authDatabase'] } : {}),
      roles: Array.isArray(body['roles']) ? (body['roles'] as DbRoleAssignment[]) : [],
      ...(typeof body['disabled'] === 'boolean' ? { disabled: body['disabled'] } : {}),
    });

    runtime.recordLog(
      'info',
      `Created database user "${created.username}" (${created.authDatabase})`
    );
    return reply.status(201).send({ user: created });
  });

  app.patch<{ Params: { id: string } }>('/admin/security/users/:id', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const body = assertObjectBody(req.body);
    const updated = await runtime.updateDbUser(req.params.id, {
      ...(typeof body['password'] === 'string' ? { password: body['password'] } : {}),
      ...(Array.isArray(body['roles']) ? { roles: body['roles'] as DbRoleAssignment[] } : {}),
      ...(typeof body['disabled'] === 'boolean' ? { disabled: body['disabled'] } : {}),
    });

    runtime.recordLog('info', `Updated database user "${updated.username}" (${updated.id})`);
    return { user: updated };
  });

  app.delete<{ Params: { id: string } }>('/admin/security/users/:id', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const deleted = await runtime.deleteDbUser(req.params.id);
    runtime.recordLog('info', `Deleted database user "${deleted.username}" (${deleted.id})`);
    return { deleted: true, user: deleted };
  });

  app.get('/admin/security/roles', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    return runtime.listDbRoles();
  });

  app.post('/admin/security/roles', async (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const body = assertObjectBody(req.body);
    const saved = await runtime.upsertCustomRole(
      {
        role: typeof body['role'] === 'string' ? body['role'] : '',
        db: typeof body['db'] === 'string' ? body['db'] : '',
        privileges: Array.isArray(body['privileges']) ? (body['privileges'] as DbPrivilege[]) : [],
        inheritedRoles: Array.isArray(body['inheritedRoles'])
          ? (body['inheritedRoles'] as DbRoleAssignment[])
          : undefined,
      },
      'create'
    );

    runtime.recordLog('info', `Created custom role "${saved.db}.${saved.role}"`);
    return reply.status(201).send({ role: saved });
  });

  app.put<{ Params: { db: string; role: string } }>(
    '/admin/security/roles/:db/:role',
    async (req) => {
      authenticateAdminRequest(req, runtime.adminAuth, true);
      runtime.requireEngine();
      const body = assertObjectBody(req.body);
      const saved = await runtime.upsertCustomRole(
        {
          role: req.params.role,
          db: req.params.db,
          privileges: Array.isArray(body['privileges'])
            ? (body['privileges'] as DbPrivilege[])
            : [],
          inheritedRoles: Array.isArray(body['inheritedRoles'])
            ? (body['inheritedRoles'] as DbRoleAssignment[])
            : undefined,
        },
        'upsert'
      );

      runtime.recordLog('info', `Updated custom role "${saved.db}.${saved.role}"`);
      return { role: saved };
    }
  );

  app.delete<{ Params: { db: string; role: string } }>(
    '/admin/security/roles/:db/:role',
    async (req) => {
      authenticateAdminRequest(req, runtime.adminAuth, true);
      runtime.requireEngine();
      const deleted = await runtime.deleteCustomRole(req.params.db, req.params.role);
      runtime.recordLog('info', `Deleted custom role "${deleted.db}.${deleted.role}"`);
      return { deleted: true, role: deleted };
    }
  );
}
