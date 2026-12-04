import type { FastifyRequest } from 'fastify';
import type { RepoApiKeyRecord } from '@gitdb/core';
import type { ApiKeyScope, ApiKeyService } from '../auth/api-keys.js';
import type { AdminAuthService, AdminSessionClaims } from '../auth/session.js';

export const ADMIN_SESSION_COOKIE = 'gitdb_admin_session';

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

export function authenticateApiRequest(
  req: FastifyRequest,
  apiKeys: ApiKeyService,
  scope: ApiKeyScope,
  collection?: string,
  database?: string
): RepoApiKeyRecord {
  const rawKey = extractApiKeyFromRequest(req);
  return apiKeys.authenticate(rawKey, scope, collection, database);
}
