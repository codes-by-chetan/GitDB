import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ConfigurationError, ValidationError } from '@gitdb/core';
import {
  ADMIN_SESSION_COOKIE,
  authenticateAdminRequest,
  parseCookieHeader,
} from '../middleware/auth.js';
import type { GitDBServerRuntime } from '../runtime.js';

const REPO_SEGMENT_REGEX = /^[a-zA-Z0-9._-]+$/;

function assertValidRepoSegment(val: unknown, label: string): string {
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new ValidationError(`GitHub ${label} is required.`);
  }
  const trimmed = val.trim();
  if (trimmed.includes('..') || !REPO_SEGMENT_REGEX.test(trimmed)) {
    throw new ValidationError(`Invalid GitHub ${label}; contains disallowed characters.`);
  }
  return trimmed;
}

function setSessionCookie(reply: FastifyReply, token: string, req: FastifyRequest): void {
  const isHttps = req.protocol === 'https';
  const secureFlag = isHttps ? '; Secure' : '';
  reply.header(
    'Set-Cookie',
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secureFlag}`
  );
}

function clearSessionCookie(reply: FastifyReply): void {
  reply.header(
    'Set-Cookie',
    `${ADMIN_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`
  );
}

/**
 * Registers Admin authentication, bootstrap setup, and GitHub connection endpoints (`/admin/*`).
 */
export function registerAdminAuthRoutes(app: FastifyInstance, runtime: GitDBServerRuntime): void {
  app.get('/admin/session', (req) => {
    const cookieToken = parseCookieHeader(req.headers.cookie, ADMIN_SESSION_COOKIE);
    const setupState = runtime.getSetupState();
    if (!cookieToken) {
      return { authenticated: false, setupState };
    }
    try {
      const claims = runtime.adminAuth.verifySessionCookie(cookieToken);
      return {
        authenticated: true,
        user: claims.sub,
        csrfToken: claims.csrfToken,
        setupState,
      };
    } catch {
      return { authenticated: false, setupState };
    }
  });

  app.post('/admin/login', async (req, reply) => {
    const body = (req.body ?? {}) as {
      bootstrapToken?: string | undefined;
      username?: string | undefined;
      password?: string | undefined;
    };

    const { cookieToken, claims } = await runtime.adminAuth.login(
      {
        bootstrapToken: body.bootstrapToken,
        username: body.username,
        password: body.password,
      },
      req.ip || 'unknown'
    );

    setSessionCookie(reply, cookieToken, req);
    runtime.recordLog('info', `Admin session authenticated (${claims.sub})`);

    return {
      authenticated: true,
      user: claims.sub,
      csrfToken: claims.csrfToken,
      setupState: runtime.getSetupState(),
    };
  });

  app.post('/admin/logout', (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.put('/admin/auth/password', async (req, reply) => {
    const claims = authenticateAdminRequest(req, runtime.adminAuth, true);
    const body = (req.body ?? {}) as { currentPassword?: string; newPassword?: string };

    if (typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string') {
      throw new ValidationError('currentPassword and newPassword are required.');
    }
    if (body.newPassword.length < 10) {
      throw new ValidationError('New admin password must be at least 10 characters long.');
    }

    await runtime.rotateAdminPassword(body.currentPassword, body.newPassword);
    const refreshed = runtime.adminAuth.issueSession(claims.sub);
    setSessionCookie(reply, refreshed.cookieToken, req);
    runtime.recordLog('info', 'Admin password rotated and active sessions invalidated.');

    return {
      ok: true,
      csrfToken: refreshed.claims.csrfToken,
    };
  });

  app.post('/admin/setup', async (req, reply) => {
    const claims = authenticateAdminRequest(req, runtime.adminAuth, true);
    const body = (req.body ?? {}) as {
      pat?: string | undefined;
      owner?: string | undefined;
      repo?: string | undefined;
      branch?: string | undefined;
      createPrivateRepo?: boolean | undefined;
      adminUsername?: string | undefined;
      adminPassword?: string | undefined;
    };

    if (
      body.pat &&
      body.pat.trim().length > 0 &&
      runtime.patStore.isEnvLocked() &&
      body.pat.trim() !== runtime.patStore.getPat()
    ) {
      throw new ValidationError(
        'Cannot override GITDB_GITHUB_PAT from setup UI while set in server environment variables.'
      );
    }

    const owner =
      body.createPrivateRepo && (!body.owner || body.owner.trim().length === 0)
        ? ''
        : assertValidRepoSegment(body.owner, 'owner');
    const repo = assertValidRepoSegment(body.repo, 'repository');
    const branch = body.branch?.trim() ? body.branch.trim() : undefined;

    let initialAdmin: { username: string; password: string } | undefined;
    if (body.adminPassword !== undefined) {
      if (typeof body.adminPassword !== 'string' || body.adminPassword.length < 10) {
        throw new ValidationError('Admin password must be at least 10 characters long.');
      }
      initialAdmin = {
        username: body.adminUsername?.trim() || 'admin',
        password: body.adminPassword,
      };
    }

    const hydrated = await runtime.connectAndHydrateRepository({
      pat: body.pat,
      owner,
      repo,
      branch,
      createPrivateRepo: body.createPrivateRepo,
      initialAdmin,
    });

    let nextCsrf = claims.csrfToken;
    if (initialAdmin || hydrated.auth) {
      const targetUser = initialAdmin?.username ?? hydrated.auth?.admin.username ?? claims.sub;
      const issued = runtime.adminAuth.issueSession(targetUser);
      setSessionCookie(reply, issued.cookieToken, req);
      nextCsrf = issued.claims.csrfToken;
    }

    return {
      ok: true,
      csrfToken: nextCsrf,
      hydrated: {
        initializedFresh: hydrated.initializedFresh,
        repository: hydrated.repository.fullName,
        branch: hydrated.branch,
        schemaCount: hydrated.schemaCount,
      },
      setupState: runtime.getSetupState(),
    };
  });

  app.get('/admin/github/connection', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    const setup = runtime.getSetupState();
    return {
      hasEnvPat: setup.hasEnvPat,
      hasPat: setup.hasPat,
      maskedPat: setup.maskedPat,
      patSource: runtime.patStore.getSource(),
      owner: setup.owner,
      repo: setup.repo,
      branch: setup.branch,
      privateRepo: setup.privateRepo,
      lifecycleState: setup.lifecycleState,
    };
  });

  app.post('/admin/github/verify', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    const body = (req.body ?? {}) as { pat?: string | undefined; store?: boolean | undefined };
    try {
      return await runtime.verifyGitHubPat(body.pat, body.store ?? true);
    } catch (err) {
      if (err instanceof ConfigurationError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }
  });

  app.get('/admin/github/repositories', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    try {
      const repos = await runtime.listGitHubRepositories();
      return { repositories: repos };
    } catch (err) {
      if (err instanceof ConfigurationError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }
  });

  app.put('/admin/github/connection', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    const body = (req.body ?? {}) as {
      pat?: string | undefined;
      owner?: string | undefined;
      repo?: string | undefined;
      branch?: string | undefined;
    };
    const owner = assertValidRepoSegment(body.owner, 'owner');
    const repo = assertValidRepoSegment(body.repo, 'repository');

    if (
      body.pat &&
      body.pat.trim().length > 0 &&
      runtime.patStore.isEnvLocked() &&
      body.pat.trim() !== runtime.patStore.getPat()
    ) {
      throw new ValidationError('Cannot modify GITDB_GITHUB_PAT when locked by environment.');
    }

    const hydrated = await runtime.connectAndHydrateRepository({
      pat: body.pat,
      owner,
      repo,
      branch: body.branch?.trim() || undefined,
    });

    return {
      ok: true,
      hydrated: {
        initializedFresh: hydrated.initializedFresh,
        repository: hydrated.repository.fullName,
        branch: hydrated.branch,
        schemaCount: hydrated.schemaCount,
      },
      setupState: runtime.getSetupState(),
    };
  });
}
