import type { Request, RequestHandler, Response } from 'express';
import { requireAuthContext } from '../middlewares/auth.middleware.js';
import type { AppServices } from '../services/index.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { normalizeIfMatchHeader } from '../utils/sanitize.util.js';

export interface UserController {
  listUsers: RequestHandler;
  getUserById: RequestHandler;
  updateMyProfile: RequestHandler;
  updateUserRole: RequestHandler;
  updateUserStatus: RequestHandler;
  deleteUser: RequestHandler;
}

export function createUserController(services: AppServices): UserController {
  return {
    listUsers: asyncHandler(async (req: Request, res: Response) => {
      const limit = typeof req.query['limit'] === 'string' ? Number(req.query['limit']) : undefined;
      const cursor = typeof req.query['cursor'] === 'string' ? req.query['cursor'] : undefined;
      const page = await services.userService.listUsers({ limit, cursor });
      res.status(200).json(new ApiResponse(200, page, 'Fetched users from GitDB.'));
    }),

    getUserById: asyncHandler(async (req: Request, res: Response) => {
      const id = String(req.params['id']);
      const user = await services.userService.getUserById(id);
      res.setHeader('ETag', `"${user.revision}"`);
      res.status(200).json(new ApiResponse(200, { user }, 'Fetched user profile.'));
    }),

    updateMyProfile: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const body = req.body as { name?: string; bio?: string };
      const ifMatch = normalizeIfMatchHeader(req.header('if-match'));
      const updated = await services.userService.updateMyProfile(ctx, body, ifMatch || undefined);
      res.setHeader('ETag', `"${updated.revision}"`);
      res.status(200).json(new ApiResponse(200, { user: updated }, 'Profile updated.'));
    }),

    updateUserRole: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const targetId = String(req.params['id']);
      const body = req.body as { role: 'member' | 'admin' };
      const ifMatch = normalizeIfMatchHeader(req.header('if-match'));
      const updated = await services.userService.updateUserRole(
        targetId,
        body.role,
        ctx.user.id,
        ifMatch || undefined
      );
      res.setHeader('ETag', `"${updated.revision}"`);
      res
        .status(200)
        .json(new ApiResponse(200, { user: updated }, `Updated user role to "${body.role}".`));
    }),

    updateUserStatus: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const targetId = String(req.params['id']);
      const body = req.body as { status: 'active' | 'suspended' };
      const ifMatch = normalizeIfMatchHeader(req.header('if-match'));
      const updated = await services.userService.updateUserStatus(
        targetId,
        body.status,
        ctx.user.id,
        ifMatch || undefined
      );
      res.setHeader('ETag', `"${updated.revision}"`);
      res
        .status(200)
        .json(new ApiResponse(200, { user: updated }, `Updated user status to "${body.status}".`));
    }),

    deleteUser: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const targetId = String(req.params['id']);
      const ifMatch = normalizeIfMatchHeader(req.header('if-match'));
      const outcome = await services.userService.deleteUser(targetId, ctx.user.id, ifMatch);
      res.status(200).json(new ApiResponse(200, outcome, 'Deleted user document from GitDB.'));
    }),
  };
}
