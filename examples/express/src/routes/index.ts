import { Router, type RequestHandler } from 'express';
import type { AppControllers } from '../controllers/index.js';
import { createAuthRouter } from './auth.routes.js';
import { createNoteRouter } from './note.routes.js';
import { createSystemRouter } from './system.routes.js';
import { createUserRouter } from './user.routes.js';

export interface ApiRouterDeps {
  controllers: AppControllers;
  authMiddleware: RequestHandler;
  registerLimiter: RequestHandler;
  loginLimiter: RequestHandler;
}

export function createApiRouter(deps: ApiRouterDeps): Router {
  const router = Router();

  const routeTable: Array<{ path: string; route: Router }> = [
    { path: '/health', route: createSystemRouter(deps.controllers.systemController) },
    {
      path: '/auth',
      route: createAuthRouter({
        controller: deps.controllers.authController,
        authMiddleware: deps.authMiddleware,
        registerLimiter: deps.registerLimiter,
        loginLimiter: deps.loginLimiter,
      }),
    },
    {
      path: '/users',
      route: createUserRouter({
        controller: deps.controllers.userController,
        authMiddleware: deps.authMiddleware,
      }),
    },
    {
      path: '/notes',
      route: createNoteRouter({
        controller: deps.controllers.noteController,
        authMiddleware: deps.authMiddleware,
      }),
    },
  ];

  for (const entry of routeTable) {
    router.use(entry.path, entry.route);
  }

  return router;
}
