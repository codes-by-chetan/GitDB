import { Router, type RequestHandler } from 'express';
import type { AuthController } from '../controllers/auth.controller.js';
import { validate } from '../middlewares/validate.middleware.js';
import {
  changePasswordValidation,
  loginValidation,
  registerValidation,
} from '../validations/auth.validation.js';

export interface AuthRouterDeps {
  controller: AuthController;
  authMiddleware: RequestHandler;
  registerLimiter: RequestHandler;
  loginLimiter: RequestHandler;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();

  router.post(
    '/register',
    deps.registerLimiter,
    validate(registerValidation),
    deps.controller.register
  );
  router.post('/login', deps.loginLimiter, validate(loginValidation), deps.controller.login);

  router.get('/me', deps.authMiddleware, deps.controller.getMe);
  router.post('/logout', deps.authMiddleware, deps.controller.logout);
  router.post('/logout-all', deps.authMiddleware, deps.controller.logoutAll);
  router.post(
    '/change-password',
    deps.authMiddleware,
    validate(changePasswordValidation),
    deps.controller.changePassword
  );

  return router;
}
