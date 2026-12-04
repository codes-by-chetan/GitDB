import { Router, type RequestHandler } from 'express';
import type { UserController } from '../controllers/user.controller.js';
import { authorize } from '../middlewares/auth.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import {
  listUsersValidation,
  updateProfileValidation,
  updateUserRoleValidation,
  updateUserStatusValidation,
  userIdValidation,
} from '../validations/user.validation.js';

export interface UserRouterDeps {
  controller: UserController;
  authMiddleware: RequestHandler;
}

export function createUserRouter(deps: UserRouterDeps): Router {
  const router = Router();

  router.use(deps.authMiddleware);

  // Authenticated self-service profile endpoint
  router.patch('/me', validate(updateProfileValidation), deps.controller.updateMyProfile);

  // Admin-only RBAC user management routes
  router.get('/', authorize('admin'), validate(listUsersValidation), deps.controller.listUsers);
  router.get('/:id', authorize('admin'), validate(userIdValidation), deps.controller.getUserById);
  router.patch(
    '/:id/role',
    authorize('admin'),
    validate(updateUserRoleValidation),
    deps.controller.updateUserRole
  );
  router.patch(
    '/:id/status',
    authorize('admin'),
    validate(updateUserStatusValidation),
    deps.controller.updateUserStatus
  );
  router.delete('/:id', authorize('admin'), validate(userIdValidation), deps.controller.deleteUser);

  return router;
}
