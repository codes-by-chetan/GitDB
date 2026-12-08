import {
  type DocumentRecord,
  GitDBPreconditionError,
  GitDBUniqueConstraintError,
} from '@gitdb/client';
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
  constructor(private readonly gitdb: GitDBContext) {}

  private assertGitDBConfigured(): void {
    if (!this.gitdb.config.hasConfiguredApiKey) {
      throw new ApiError(
        503,
        'GITDB_API_KEY is missing or still set to a placeholder. Create a scoped API key in GitDB Studio and configure GITDB_API_KEY in .env.',
        'GITDB_API_KEY_MISSING'
      );
    }
  }

  public async register(input: RegisterInput): Promise<AuthResult> {
    this.assertGitDBConfigured();
    await this.gitdb.ensureSchemasSynced();

    const normalizedEmail = normalizeEmail(input.email);
    // Indexed existence check determines whether this very first account bootstraps as admin.
    const existingAny = await this.gitdb.UserModel.exists({});
    const role = existingAny === null ? 'admin' : 'member';
    const passwordHash = await hashPassword(input.password);
    const jti = generateSessionId();

    let created: DocumentRecord<UserDocument>;
    try {
      const userDoc = new this.gitdb.UserModel({
        name: input.name.trim(),
        email: normalizedEmail,
        role,
        status: 'active',
        bio: (input.bio ?? '').trim(),
        passwordHash,
        activeTokenIds: [jti],
        lastLoginAt: new Date().toISOString(),
      });
      await userDoc.save();
      created = userDoc.toRecord();
    } catch (err) {
      if (err instanceof GitDBUniqueConstraintError || err instanceof GitDBPreconditionError) {
        throw new ApiError(
          409,
          `An account with email "${normalizedEmail}" already exists.`,
          'EMAIL_ALREADY_EXISTS'
        );
      }
      throw err;
    }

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
  }

  public async login(input: LoginInput): Promise<AuthResult> {
    this.assertGitDBConfigured();
    await this.gitdb.ensureSchemasSynced();

    const normalizedEmail = normalizeEmail(input.email);
    const match = await this.gitdb.UserModel.findOne({ email: normalizedEmail });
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
