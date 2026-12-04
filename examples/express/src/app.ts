import express, { type Express } from 'express';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvConfig, type EnvConfig } from './config/env.config.js';
import {
  createGitDBContext,
  type CreateGitDBContextOptions,
  type GitDBContext,
} from './config/gitdb.config.js';
import { createControllers, type AppControllers } from './controllers/index.js';
import {
  createAuthMiddleware,
  createRateLimiter,
  errorHandler,
  notFoundHandler,
  requestLoggerMiddleware,
  securityHeadersMiddleware,
} from './middlewares/index.js';
import { createApiRouter } from './routes/index.js';
import { createServices, type AppServices } from './services/index.js';

export interface CreateExpressAppOptions {
  envOverrides?: Partial<EnvConfig> | undefined;
  gitdbOptions?: CreateGitDBContextOptions | undefined;
  rateLimits?: {
    registerMax?: number | undefined;
    loginMax?: number | undefined;
    windowMs?: number | undefined;
  };
}

export interface ExpressAppBundle {
  app: Express;
  config: EnvConfig;
  context: GitDBContext;
  services: AppServices;
  controllers: AppControllers;
}

export function createExpressApp(options: CreateExpressAppOptions = {}): ExpressAppBundle {
  const config = loadEnvConfig(options.envOverrides);
  const context = createGitDBContext(config, options.gitdbOptions);
  const services = createServices(context);
  const controllers = createControllers(services, config);

  const authMiddleware = createAuthMiddleware(context);
  const windowMs = options.rateLimits?.windowMs ?? 15 * 60 * 1000;
  const registerLimiter = createRateLimiter({
    keyPrefix: 'register',
    windowMs,
    maxRequests: options.rateLimits?.registerMax ?? 25,
    message: 'Too many registration requests from this client. Please try again later.',
  });
  const loginLimiter = createRateLimiter({
    keyPrefix: 'login',
    windowMs,
    maxRequests: options.rateLimits?.loginMax ?? 40,
    message: 'Too many login attempts from this client. Please wait before trying again.',
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(securityHeadersMiddleware);
  app.use(requestLoggerMiddleware);
  app.use(express.json({ limit: '100kb' }));

  const apiRouter = createApiRouter({
    controllers,
    authMiddleware,
    registerLimiter,
    loginLimiter,
  });

  app.use('/api/v1', apiRouter);
  app.use('/api', notFoundHandler);

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const publicDir = resolve(currentDir, '../public');
  if (existsSync(publicDir)) {
    app.use(express.static(publicDir, { index: 'index.html' }));
    app.get('/', (_req, res) => {
      res.sendFile(resolve(publicDir, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return {
    app,
    config,
    context,
    services,
    controllers,
  };
}
