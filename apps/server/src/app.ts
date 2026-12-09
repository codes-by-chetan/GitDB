import { existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { toPublicErrorPayload, ValidationError } from '@gitdb/core';
import { sanitizePayload, SchemaValidationError } from '@gitdb/schema';
import { createFastifyLoggerOptions } from './lifecycle/logger.js';
import { MetricsRegistry } from './lifecycle/metrics.js';
import { assertMemoryAllowsRead } from './middleware/memory-guard.js';
import { registerNetworkAccessHook, resolveRequestClientIp } from './middleware/network-guard.js';
import { BoundedSlidingWindowRateLimiter } from './middleware/rate-limit.js';
import { buildOpenApiSpec } from './openapi.js';
import { registerAdminAuthRoutes } from './routes/admin-auth.js';
import { registerAdminCollectionAndKeyRoutes } from './routes/admin-collections.js';
import { registerAdminSecurityRoutes } from './routes/admin-security.js';
import { registerAdminStorageRoutes } from './routes/admin-storage.js';
import { registerAdminSyncRoutes } from './routes/admin-sync.js';
import { registerAdminSystemRoutes } from './routes/admin-system.js';
import { registerCollectionRoutes } from './routes/collections.js';
import { registerDocumentRoutes } from './routes/documents.js';
import { registerHealthRoutes } from './routes/health.js';
import { GitDBServerRuntime, type GitDBRuntimeOptions } from './runtime.js';

export interface CreateGitDBAppOptions {
  runtime?: GitDBServerRuntime | undefined;
  runtimeOptions?: GitDBRuntimeOptions | undefined;
  bodyLimitBytes?: number | undefined;
  trustProxy?: boolean | undefined;
  apiRateLimitPerMinute?: number | undefined;
  adminDistDir?: string | undefined;
  enablePublicMetrics?: boolean | undefined;
  logger?: boolean | undefined;
}

function resolveAdminDistDir(explicitDir?: string): string | undefined {
  const candidates = [
    explicitDir,
    process.env['GITDB_ADMIN_DIST_DIR'],
    resolve(dirname(fileURLToPath(import.meta.url)), '../../admin/dist'),
    resolve(process.cwd(), 'apps/admin/dist'),
  ];
  for (const dir of candidates) {
    if (dir && existsSync(join(dir, 'index.html'))) {
      return dir;
    }
  }
  return undefined;
}

export interface CreatedGitDBApp {
  app: FastifyInstance;
  runtime: GitDBServerRuntime;
  rateLimiter: BoundedSlidingWindowRateLimiter;
  metrics: MetricsRegistry;
}

/**
 * Constructs and configures the Fastify server instance with bounded body limits,
 * prototype-pollution guards, sliding-window rate limiting, sanitized error mapping,
 * health probes, OpenAPI spec, and `/api/v1` routes.
 */
export function createGitDBApp(options: CreateGitDBAppOptions = {}): CreatedGitDBApp {
  const runtime = options.runtime ?? new GitDBServerRuntime(options.runtimeOptions);
  const metrics = new MetricsRegistry();
  const rateLimiter = new BoundedSlidingWindowRateLimiter({
    windowMs: 60_000,
    maxRequests:
      options.apiRateLimitPerMinute ?? options.runtimeOptions?.apiRateLimitPerMinute ?? 120,
    maxTrackedClients: 4096,
  });

  const app = Fastify({
    logger: createFastifyLoggerOptions(Boolean(options.logger), () =>
      runtime.getExtraSecretsForRedaction()
    ),
    bodyLimit: options.bodyLimitBytes ?? 1024 * 1024, // 1 MB transport ceiling
    trustProxy: options.trustProxy ?? false,
  });

  const reqStartTimes = new WeakMap<FastifyRequest, number>();
  registerNetworkAccessHook(app, runtime);
  app.addHook('onRequest', async (req) => {
    reqStartTimes.set(req, performance.now());
    await Promise.resolve();
  });
  app.addHook('onResponse', async (req, reply) => {
    const start = reqStartTimes.get(req) ?? performance.now();
    const routePattern = req.routeOptions?.url ?? (req.url.split('?')[0] || '/');
    metrics.recordHttpRequest(
      req.method,
      routePattern,
      reply.statusCode,
      performance.now() - start
    );
    await Promise.resolve();
  });

  // Replace default parser so __proto__ / constructor / prototype keys reach sanitizePayload()
  // instead of being silently stripped before schema/security inspection.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf8');
    if (raw.trim().length === 0) {
      done(new ValidationError('JSON request body cannot be empty.'));
      return;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      done(null, parsed);
    } catch {
      done(new ValidationError('Malformed JSON request body.'));
    }
  });

  // Global sanitized error mapper: never exposes raw upstream GitHub bodies, PATs, or stack traces.
  app.setErrorHandler((err, _req, reply) => {
    const fastifyErr = err as { code?: string; statusCode?: number; message?: string };

    if (fastifyErr.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || fastifyErr.statusCode === 413) {
      return reply.status(413).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request body exceeds maximum allowed transport byte limit.',
          retryable: false,
        },
      });
    }

    if (fastifyErr.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Malformed JSON request body.',
          retryable: false,
        },
      });
    }

    const mapped = toPublicErrorPayload(err, runtime.getExtraSecretsForRedaction());
    for (const [headerName, headerValue] of Object.entries(mapped.headers)) {
      reply.header(headerName, headerValue);
    }
    return reply.status(mapped.statusCode).send(mapped.body);
  });

  // Security & lifecycle gate for `/api/v1/*` routes.
  app.addHook('preValidation', async (req, reply) => {
    const pathOnly = req.url.split('?')[0] ?? req.url;

    if (!pathOnly.startsWith('/api/v1')) {
      return;
    }

    // OpenAPI spec remains inspectable without DB credentials or ready state.
    if (pathOnly === '/api/v1/openapi.json') {
      return;
    }

    const rl = rateLimiter.assertAllowed(resolveRequestClientIp(req, runtime));
    reply.header('X-RateLimit-Limit', String(rl.limit));
    reply.header('X-RateLimit-Remaining', String(rl.remaining));

    // Gate non-essential reads during critical RSS pressure with 503 Retry-After.
    if (req.method === 'GET') {
      assertMemoryAllowsRead(runtime.memoryWatchdog, pathOnly);
    }

    // Gate DB routes with 503 during awaiting-github-setup, degraded, or draining.
    runtime.requireEngine();

    // Run strict JSON safety/depth sanitizer before handlers touch parsed request bodies.
    if (req.body !== undefined) {
      try {
        req.body = sanitizePayload(req.body, {
          maxDepth: runtime.getSettings().limits.maxNestingDepth,
        });
      } catch (err) {
        if (err instanceof SchemaValidationError) {
          throw new ValidationError(err.message, { issues: err.issues }, err);
        }
        throw err;
      }
    }
    await Promise.resolve();
  });

  registerHealthRoutes(app, runtime);

  app.get('/api/v1/openapi.json', () => buildOpenApiSpec());

  registerCollectionRoutes(app, runtime);
  registerDocumentRoutes(app, runtime);
  registerAdminAuthRoutes(app, runtime);
  registerAdminCollectionAndKeyRoutes(app, runtime);
  registerAdminSecurityRoutes(app, runtime);
  registerAdminStorageRoutes(app, runtime);
  registerAdminSyncRoutes(app, runtime);
  registerAdminSystemRoutes(app, runtime, metrics);

  if (options.enablePublicMetrics ?? process.env['GITDB_ENABLE_METRICS_ENDPOINT'] === 'true') {
    app.get('/metrics', async (_req, reply) => {
      reply.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      return reply.send(await metrics.toPrometheusText(runtime));
    });
  }

  const adminDistDir = resolveAdminDistDir(options.adminDistDir);
  const assetsRootDir = adminDistDir ? resolve(adminDistDir, 'assets') : undefined;
  if (adminDistDir) {
    void app.register(fastifyStatic, {
      root: adminDistDir,
      prefix: '/',
      wildcard: false,
    });

    // Serve hashed Vite bundles dynamically so rebuilding apps/admin/dist while the server is
    // running never falls through to the SPA index.html fallback with text/html MIME type.
    app.get<{ Params: { '*': string } }>('/assets/*', (req, reply) => {
      const rawRel = req.params['*'].replace(/^\/+/, '');
      if (!rawRel || rawRel.includes('..') || rawRel.includes('\\') || !assetsRootDir) {
        return reply.status(404).send({
          error: { code: 'NOT_FOUND', message: 'Asset not found.', retryable: false },
        });
      }
      const candidatePath = resolve(assetsRootDir, rawRel);
      if (
        (candidatePath !== assetsRootDir && !candidatePath.startsWith(`${assetsRootDir}${sep}`)) ||
        !existsSync(candidatePath)
      ) {
        return reply.status(404).send({
          error: { code: 'NOT_FOUND', message: 'Asset not found.', retryable: false },
        });
      }
      return reply.sendFile(`assets/${rawRel}`);
    });
  }

  app.setNotFoundHandler((req, reply) => {
    const pathOnly = req.url.split('?')[0] ?? req.url;
    if (
      pathOnly.startsWith('/api/') ||
      pathOnly === '/api' ||
      pathOnly.startsWith('/admin/') ||
      pathOnly === '/admin' ||
      pathOnly.startsWith('/health/') ||
      pathOnly.startsWith('/assets/')
    ) {
      return reply.status(404).send({
        error: {
          code: 'NOT_FOUND',
          message: `Route ${req.method} ${pathOnly} not found.`,
          retryable: false,
        },
      });
    }

    if (adminDistDir && req.method === 'GET') {
      return reply.sendFile('index.html');
    }

    return reply.status(404).send({
      error: {
        code: 'NOT_FOUND',
        message: 'Requested route or admin bundle not found.',
        retryable: false,
      },
    });
  });

  app.addHook('onClose', () => {
    runtime.stopBackgroundTasks();
  });

  return { app, runtime, rateLimiter, metrics };
}
