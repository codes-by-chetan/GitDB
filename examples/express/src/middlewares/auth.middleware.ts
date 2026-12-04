import type { Request, RequestHandler } from 'express';
import type { DocumentRecord } from '@gitdb/client';
import type { GitDBContext } from '../config/gitdb.config.js';
import type { UserDocument } from '../models/user.model.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { parseCookies, verifyAccessToken, type UserRole } from '../utils/crypto.util.js';
import { toPublicUser, type PublicUser } from '../utils/sanitize.util.js';

export interface AuthContext {
  user: PublicUser;
  userRecord: DocumentRecord<UserDocument>;
  tokenId: string;
  token: string;
}

const requestAuthStore = new WeakMap<Request, AuthContext>();

export function getAuthContext(req: Request): AuthContext | undefined {
  return requestAuthStore.get(req);
}

export function requireAuthContext(req: Request): AuthContext {
  const ctx = requestAuthStore.get(req);
  if (!ctx) {
    throw new ApiError(401, 'Authentication required.', 'UNAUTHORIZED');
  }
  return ctx;
}

function extractRequestToken(req: Request, cookieName: string): string | null {
  const authHeader = req.header('authorization');
  if (authHeader) {
    const [scheme, value] = authHeader.split(/\s+/);
    if (scheme?.toLowerCase() === 'bearer' && value) {
      return value.trim();
    }
  }

  const cookies = parseCookies(req.header('cookie'));
  const cookieToken = cookies[cookieName];
  if (cookieToken) {
    return cookieToken;
  }

  return null;
}

export function createAuthMiddleware(gitdb: GitDBContext): RequestHandler {
  return asyncHandler(async (req, _res, next) => {
    const token = extractRequestToken(req, gitdb.config.cookieName);
    if (!token) {
      throw new ApiError(401, 'Missing authentication session or Bearer token.', 'UNAUTHORIZED');
    }

    const decoded = verifyAccessToken(token, gitdb.config.authSecret);
    const userRecord = await gitdb.UserModel.findById(decoded.sub);
    if (!userRecord) {
      throw new ApiError(401, 'User account no longer exists.', 'INVALID_SESSION');
    }

    if (userRecord.document.status !== 'active') {
      throw new ApiError(403, 'Account is currently suspended.', 'ACCOUNT_SUSPENDED');
    }

    const activeTokenIds = Array.isArray(userRecord.document.activeTokenIds)
      ? userRecord.document.activeTokenIds
      : [];
    if (!activeTokenIds.includes(decoded.jti)) {
      throw new ApiError(401, 'Session has been revoked. Please sign in again.', 'SESSION_REVOKED');
    }

    requestAuthStore.set(req, {
      user: toPublicUser(userRecord),
      userRecord,
      tokenId: decoded.jti,
      token,
    });

    next();
  });
}

export function authorize(...allowedRoles: UserRole[]): RequestHandler {
  return (req, _res, next): void => {
    const ctx = requestAuthStore.get(req);
    if (!ctx) {
      next(new ApiError(401, 'Authentication required.', 'UNAUTHORIZED'));
      return;
    }

    if (!allowedRoles.includes(ctx.user.role)) {
      next(
        new ApiError(
          403,
          `Access denied: requires role [${allowedRoles.join(' | ')}], current role is "${ctx.user.role}".`,
          'FORBIDDEN'
        )
      );
      return;
    }

    next();
  };
}
