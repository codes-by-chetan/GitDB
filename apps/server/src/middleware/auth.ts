import type { FastifyRequest } from 'fastify';
import {
  ForbiddenError,
  UnauthorizedError,
  type DbAction,
  type RepoApiKeyRecord,
} from '@gitdb/core';
import type { ApiKeyScope, ApiKeyService } from '../auth/api-keys.js';
import {
  DATA_API_USER_TOKEN_PREFIX,
  type DbUserPublicView,
  type RbacEngine,
} from '../auth/rbac.js';
import type { AdminAuthService, AdminSessionClaims } from '../auth/session.js';

export const ADMIN_SESSION_COOKIE = 'gitdb_admin_session';

export interface AuthenticateApiOptions {
  scope: ApiKeyScope;
  action: DbAction;
  collection?: string | undefined;
  database?: string | undefined;
}

export interface AuthenticatedDataPrincipal {
  kind: 'api-key' | 'db-user';
  databases?: string[] | undefined;
  collections?: string[] | undefined;
  apiKey?: RepoApiKeyRecord | undefined;
  dbUser?: DbUserPublicView | undefined;
}

export function parseCookieHeader(
  headerValue: string | undefined,
  cookieName: string
): string | undefined {
  if (!headerValue) return undefined;
  for (const part of headerValue.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name === cookieName) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return undefined;
}

export function extractApiKeyFromRequest(req: FastifyRequest): string | undefined {
  const xApiKey = req.headers['x-gitdb-api-key'];
  if (typeof xApiKey === 'string' && xApiKey.trim().length > 0) {
    return xApiKey.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return undefined;
}

export function parseBasicAuthCredentials(
  authorizationHeader: string | undefined
): { username: string; password: string } | undefined {
  if (typeof authorizationHeader !== 'string') return undefined;
  if (!authorizationHeader.toLowerCase().startsWith('basic ')) return undefined;
  const raw = authorizationHeader.slice(6).trim();
  if (!raw) return undefined;
  let decoded: string;
  try {
    decoded = Buffer.from(raw, 'base64').toString('utf8');
  } catch {
    return undefined;
  }
  const colonIdx = decoded.indexOf(':');
  if (colonIdx <= 0) return undefined;
  return {
    username: decoded.slice(0, colonIdx),
    password: decoded.slice(colonIdx + 1),
  };
}

export function authenticateAdminRequest(
  req: FastifyRequest,
  adminAuth: AdminAuthService,
  requireCsrf: boolean
): AdminSessionClaims {
  const cookieToken = parseCookieHeader(req.headers.cookie, ADMIN_SESSION_COOKIE);
  const claims = adminAuth.verifySessionCookie(cookieToken);

  if (requireCsrf) {
    const csrfHeader = req.headers['x-csrf-token'];
    adminAuth.verifyCsrf(claims, typeof csrfHeader === 'string' ? csrfHeader : undefined);
  }
  return claims;
}

function authorizeDbUserPrincipal(
  rbac: RbacEngine,
  user: DbUserPublicView,
  options: AuthenticateApiOptions
): AuthenticatedDataPrincipal {
  if (options.database === undefined) {
    const allowedDbs = rbac.getAllowedDatabases(user, options.action);
    if (allowedDbs !== null && allowedDbs.length === 0) {
      throw new ForbiddenError(
        `Database user "${user.username}" is not authorized for action "${options.action}".`
      );
    }
    return {
      kind: 'db-user',
      databases: allowedDbs ?? undefined,
      dbUser: user,
    };
  }

  if (
    !rbac.isAuthorized(user, {
      db: options.database,
      collection: options.collection,
      action: options.action,
    })
  ) {
    const targetDesc = options.collection
      ? `${options.database}.${options.collection}`
      : options.database;
    throw new ForbiddenError(
      `Database user "${user.username}" lacks "${options.action}" privilege on "${targetDesc}".`
    );
  }

  const allowedCollections = rbac.getAllowedCollections(user, options.database, options.action);
  return {
    kind: 'db-user',
    collections: allowedCollections ?? undefined,
    dbUser: user,
  };
}

export async function authenticateApiRequest(
  req: FastifyRequest,
  authCtx: { apiKeys: ApiKeyService; rbac: RbacEngine },
  options: AuthenticateApiOptions
): Promise<AuthenticatedDataPrincipal> {
  const xApiKey = req.headers['x-gitdb-api-key'];
  if (typeof xApiKey === 'string' && xApiKey.trim().length > 0) {
    const key = authCtx.apiKeys.authenticate(
      xApiKey.trim(),
      options.scope,
      options.collection,
      options.database
    );
    return {
      kind: 'api-key',
      databases: key.databases,
      collections: key.collections,
      apiKey: key,
    };
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string' || !authHeader.trim()) {
    throw new UnauthorizedError('Missing API authentication credentials.');
  }

  const basicCreds = parseBasicAuthCredentials(authHeader);
  if (basicCreds) {
    const rawAuthDb = req.headers['x-gitdb-auth-database'];
    const authDatabase =
      typeof rawAuthDb === 'string' && rawAuthDb.trim() ? rawAuthDb.trim() : undefined;
    const user = await authCtx.rbac.authenticatePassword(
      basicCreds.username,
      basicCreds.password,
      authDatabase
    );
    return authorizeDbUserPrincipal(authCtx.rbac, user, options);
  }

  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new UnauthorizedError('Missing Bearer authentication token.');
    }
    if (token.startsWith(DATA_API_USER_TOKEN_PREFIX)) {
      const user = authCtx.rbac.verifyUserToken(token);
      return authorizeDbUserPrincipal(authCtx.rbac, user, options);
    }
    const key = authCtx.apiKeys.authenticate(
      token,
      options.scope,
      options.collection,
      options.database
    );
    return {
      kind: 'api-key',
      databases: key.databases,
      collections: key.collections,
      apiKey: key,
    };
  }

  throw new UnauthorizedError('Unsupported Authorization scheme.');
}
