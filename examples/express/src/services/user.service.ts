import type { GitDBContext } from '../config/gitdb.config.js';
import type { AuthContext } from '../middlewares/auth.middleware.js';
import { ApiError } from '../utils/ApiError.js';
import { toPublicUser, type PublicUser } from '../utils/sanitize.util.js';

export interface ListUsersQuery {
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface ListUsersResult {
  items: PublicUser[];
  nextCursor?: string | undefined;
  limit: number;
}

export class UserService {
  constructor(private readonly gitdb: GitDBContext) {}

  public async listUsers(query: ListUsersQuery = {}): Promise<ListUsersResult> {
    const limit = query.limit ?? 20;
    const builder = this.gitdb.UserModel.findPage({}, { limit }).sort({ createdAt: -1 });
    if (query.cursor) {
      builder.cursor(query.cursor);
    }
    const page = await builder;

    const items: PublicUser[] = [];
    for (const ref of page.items) {
      items.push(
        toPublicUser({
          document: ref.document,
          revision: ref.revision,
          path: ref.path,
        })
      );
    }

    return {
      items,
      nextCursor: page.nextCursor,
      limit,
    };
  }

  public async getUserById(id: string): Promise<PublicUser> {
    const record = await this.gitdb.UserModel.findById(id);
    if (!record) {
      throw new ApiError(404, `User "${id}" was not found.`, 'USER_NOT_FOUND');
    }
    return toPublicUser(record);
  }

  public async updateMyProfile(
    authCtx: AuthContext,
    input: { name?: string | undefined; bio?: string | undefined },
    ifMatchRevision?: string
  ): Promise<PublicUser> {
    const patch: { name?: string; bio?: string } = {};
    if (input.name !== undefined) {
      patch.name = input.name.trim();
    }
    if (input.bio !== undefined) {
      patch.bio = input.bio.trim();
    }

    const updated = await this.gitdb.UserModel.updateById(authCtx.user.id, patch, {
      revision: ifMatchRevision || authCtx.userRecord.revision,
    });
    return toPublicUser(updated);
  }

  public async updateUserRole(
    targetUserId: string,
    role: 'member' | 'admin',
    actorId: string,
    ifMatchRevision?: string
  ): Promise<PublicUser> {
    if (targetUserId === actorId && role !== 'admin') {
      throw new ApiError(
        400,
        'Administrators cannot demote their own active admin role.',
        'CANNOT_DEMOTE_SELF'
      );
    }

    const existing = await this.gitdb.UserModel.findById(targetUserId);
    if (!existing) {
      throw new ApiError(404, `User "${targetUserId}" was not found.`, 'USER_NOT_FOUND');
    }

    const updated = await this.gitdb.UserModel.updateById(
      targetUserId,
      { role },
      { revision: ifMatchRevision || existing.revision }
    );
    return toPublicUser(updated);
  }

  public async updateUserStatus(
    targetUserId: string,
    status: 'active' | 'suspended',
    actorId: string,
    ifMatchRevision?: string
  ): Promise<PublicUser> {
    if (targetUserId === actorId && status !== 'active') {
      throw new ApiError(
        400,
        'Administrators cannot suspend their own currently signed-in account.',
        'CANNOT_SUSPEND_SELF'
      );
    }

    const existing = await this.gitdb.UserModel.findById(targetUserId);
    if (!existing) {
      throw new ApiError(404, `User "${targetUserId}" was not found.`, 'USER_NOT_FOUND');
    }

    const patch = status === 'suspended' ? { status, activeTokenIds: [] as string[] } : { status };
    const updated = await this.gitdb.UserModel.updateById(targetUserId, patch, {
      revision: ifMatchRevision || existing.revision,
    });
    return toPublicUser(updated);
  }

  public async deleteUser(
    targetUserId: string,
    actorId: string,
    ifMatchRevision: string
  ): Promise<{ deleted: true; id: string; commitSha?: string | undefined }> {
    if (targetUserId === actorId) {
      throw new ApiError(
        400,
        'Cannot delete your own currently authenticated account.',
        'CANNOT_DELETE_SELF'
      );
    }

    const existing = await this.gitdb.UserModel.findById(targetUserId);
    if (!existing) {
      throw new ApiError(404, `User "${targetUserId}" was not found.`, 'USER_NOT_FOUND');
    }

    const result = await this.gitdb.UserModel.deleteById(targetUserId, {
      revision: ifMatchRevision || existing.revision,
    });

    return {
      deleted: true,
      id: result._id,
      commitSha: result.commitSha,
    };
  }
}
