import { type DocumentRecord, GitDBPreconditionError } from '@gitdb/client';
import type { GitDBContext } from '../config/gitdb.config.js';
import type { UserDocument } from '../models/user.model.js';
import { ApiError } from '../utils/ApiError.js';
import {
  generateSessionId,
  hashPassword,
  signAccessToken,
  verifyPassword,
} from '../utils/crypto.util.js';
import { normalizeEmail, toPublicUser, type PublicUser } from '../utils/sanitize.util.js';
import type { AuthContext } from '../middlewares/auth.middleware.js';

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
  bio?: string | undefined;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  isFirstAdmin?: boolean | undefined;
}

const MAX_ACTIVE_SESSIONS_PER_USER = 10;

export class AuthService {
  private readonly knownEmailToId = new Map<string, string>();
  private registerQueue: Promise<void> = Promise.resolve();

  constructor(private readonly gitdb: GitDBContext) {}

  private withRegisterLock<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.registerQueue.then(operation, operation);
    this.registerQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private assertGitDBConfigured(): void {
    if (!this.gitdb.config.hasConfiguredApiKey) {
      throw new ApiError(
        503,
        'GITDB_API_KEY is missing or still set to a placeholder. Create a scoped API key in GitDB Studio and configure GITDB_API_KEY in .env.',
        'GITDB_API_KEY_MISSING'
      );
    }
  }

  private async findUserByEmail(email: string): Promise<{
    match: DocumentRecord<UserDocument> | null;
    totalSeen: number;
  }> {
    const normalized = normalizeEmail(email);
    let cursor: string | undefined;
    let totalSeen = 0;

    for (let pageIndex = 0; pageIndex < 25; pageIndex++) {
      const page = await this.gitdb.UserModel.list({
        limit: 20,
        cursor,
        includeValues: true,
      });

      for (const item of page.items) {
        totalSeen += 1;
        if (!item.document || !item.revision) {
          continue;
        }
        const itemEmail = normalizeEmail(item.document.email);
        this.knownEmailToId.set(itemEmail, item.document._id);
        if (itemEmail === normalized) {
          return {
            match: {
              document: item.document,
              revision: item.revision,
              path: item.path,
            },
            totalSeen,
          };
        }
      }

      if (!page.nextCursor) {
        break;
      }
      cursor = page.nextCursor;
    }

    return { match: null, totalSeen };
  }

  public async register(input: RegisterInput): Promise<AuthResult> {
    this.assertGitDBConfigured();

    return this.withRegisterLock(async () => {
      const normalizedEmail = normalizeEmail(input.email);

      // Direct bypass-cache ID check catches immediate repeat signups even if upstream tree listings lag.
      const knownId = this.knownEmailToId.get(normalizedEmail);
      if (knownId) {
        const existingById = await this.gitdb.UserModel.findById(knownId, { bypassCache: true });
        if (existingById && normalizeEmail(existingById.document.email) === normalizedEmail) {
          throw new ApiError(
            409,
            `An account with email "${normalizedEmail}" already exists.`,
            'EMAIL_ALREADY_EXISTS'
          );
        }
        this.knownEmailToId.delete(normalizedEmail);
      }

      const { match, totalSeen } = await this.findUserByEmail(normalizedEmail);
      if (match) {
        throw new ApiError(
          409,
          `An account with email "${normalizedEmail}" already exists.`,
          'EMAIL_ALREADY_EXISTS'
        );
      }

      // Promote the very first registered user in app_users to admin so RBAC endpoints can be tested immediately.
      const role = totalSeen === 0 && this.knownEmailToId.size === 0 ? 'admin' : 'member';
      const passwordHash = await hashPassword(input.password);
      const jti = generateSessionId();

      const created = await this.gitdb.UserModel.create({
        name: input.name.trim(),
        email: normalizedEmail,
        role,
        status: 'active',
        bio: (input.bio ?? '').trim(),
        passwordHash,
        activeTokenIds: [jti],
        lastLoginAt: new Date().toISOString(),
      });
      this.knownEmailToId.set(normalizedEmail, created.document._id);

      const accessToken = signAccessToken(
        { sub: created.document._id, jti, role },
        this.gitdb.config.authSecret,
        this.gitdb.config.tokenTtlSeconds
      );

      return {
        user: toPublicUser(created),
        accessToken,
        isFirstAdmin: role === 'admin',
      };
    });
  }

  public async login(input: LoginInput): Promise<AuthResult> {
    this.assertGitDBConfigured();

    const normalizedEmail = normalizeEmail(input.email);
    const { match } = await this.findUserByEmail(normalizedEmail);
    if (!match) {
      throw new ApiError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    const passwordMatches = await verifyPassword(input.password, match.document.passwordHash);
    if (!passwordMatches) {
      throw new ApiError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    if (match.document.status !== 'active') {
      throw new ApiError(
        403,
        'This account is suspended. Contact an administrator to reactivate access.',
        'ACCOUNT_SUSPENDED'
      );
    }

    const jti = generateSessionId();
    const updated = await this.appendSessionWithRetry(match, jti);

    const accessToken = signAccessToken(
      { sub: updated.document._id, jti, role: updated.document.role },
      this.gitdb.config.authSecret,
      this.gitdb.config.tokenTtlSeconds
    );

    return {
      user: toPublicUser(updated),
      accessToken,
    };
  }

  private async appendSessionWithRetry(
    record: DocumentRecord<UserDocument>,
    jti: string
  ): Promise<DocumentRecord<UserDocument>> {
    let current = record;
    for (let attempt = 0; attempt < 2; attempt++) {
      const existingTokens = Array.isArray(current.document.activeTokenIds)
        ? current.document.activeTokenIds
        : [];
      const nextTokens = [...existingTokens.slice(-(MAX_ACTIVE_SESSIONS_PER_USER - 1)), jti];

      try {
        return await this.gitdb.UserModel.updateById(
          current.document._id,
          {
            activeTokenIds: nextTokens,
            lastLoginAt: new Date().toISOString(),
          },
          { revision: current.revision }
        );
      } catch (err) {
        if (err instanceof GitDBPreconditionError && attempt === 0) {
          const refreshed = await this.gitdb.UserModel.findById(current.document._id, {
            bypassCache: true,
          });
          if (refreshed) {
            current = refreshed;
            continue;
          }
        }
        throw err;
      }
    }

    throw new ApiError(
      409,
      'Failed to persist session after concurrent update.',
      'SESSION_CONFLICT'
    );
  }

  public async logout(
    authCtx: AuthContext
  ): Promise<{ loggedOut: true; remainingSessions: number }> {
    const existingTokens = Array.isArray(authCtx.userRecord.document.activeTokenIds)
      ? authCtx.userRecord.document.activeTokenIds
      : [];
    const nextTokens = existingTokens.filter((id) => id !== authCtx.tokenId);

    await this.gitdb.UserModel.updateById(
      authCtx.user.id,
      { activeTokenIds: nextTokens },
      { revision: authCtx.userRecord.revision }
    );

    return {
      loggedOut: true,
      remainingSessions: nextTokens.length,
    };
  }

  public async logoutAll(authCtx: AuthContext): Promise<{ revokedAll: true }> {
    await this.gitdb.UserModel.updateById(
      authCtx.user.id,
      { activeTokenIds: [] },
      { revision: authCtx.userRecord.revision }
    );
    return { revokedAll: true };
  }

  public async changePassword(
    authCtx: AuthContext,
    input: ChangePasswordInput
  ): Promise<AuthResult> {
    const validCurrent = await verifyPassword(
      input.currentPassword,
      authCtx.userRecord.document.passwordHash
    );
    if (!validCurrent) {
      throw new ApiError(401, 'Current password is incorrect.', 'INVALID_PASSWORD');
    }

    const passwordHash = await hashPassword(input.newPassword);
    const nextJti = generateSessionId();

    const updated = await this.gitdb.UserModel.updateById(
      authCtx.user.id,
      {
        passwordHash,
        activeTokenIds: [nextJti],
      },
      { revision: authCtx.userRecord.revision }
    );

    const accessToken = signAccessToken(
      { sub: updated.document._id, jti: nextJti, role: updated.document.role },
      this.gitdb.config.authSecret,
      this.gitdb.config.tokenTtlSeconds
    );

    return {
      user: toPublicUser(updated),
      accessToken,
    };
  }
}
