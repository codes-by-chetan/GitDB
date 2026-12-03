import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ValidationError } from '@gitdb/core';
import { validateCollectionName } from '@gitdb/schema';
import { authenticateApiRequest } from '../middleware/auth.js';
import type { GitDBServerRuntime } from '../runtime.js';

function normalizeIfMatchHeader(headerVal: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (typeof raw !== 'string') return undefined;
  let trimmed = raw.trim();
  if (!trimmed || trimmed === '*') return undefined;
  if (trimmed.startsWith('W/')) {
    trimmed = trimmed.slice(2).trim();
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    trimmed = trimmed.slice(1, -1);
  }
  return trimmed || undefined;
}

function normalizeIdempotencyKey(req: FastifyRequest): string | undefined {
  const raw = req.headers['idempotency-key'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function assertPlainJsonObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

/**
 * Registers REST CRUD endpoints under `/api/v1/collections/:collection/documents`.
 */
export function registerDocumentRoutes(app: FastifyInstance, runtime: GitDBServerRuntime): void {
  app.post<{ Params: { collection: string } }>(
    '/api/v1/collections/:collection/documents',
    async (req, reply) => {
      const collection = validateCollectionName(req.params.collection);
      authenticateApiRequest(req, runtime.apiKeys, 'documents:write', collection);

      const engine = runtime.requireEngine();
      const body = assertPlainJsonObject(req.body);
      const idempotencyKey = normalizeIdempotencyKey(req);

      const result = await engine.createDocument(collection, body, { idempotencyKey });
      reply.header('ETag', `"${result.revision}"`);
      return reply.status(201).send(result);
    }
  );

  app.get<{
    Params: { collection: string };
    Querystring: { cursor?: string | undefined; limit?: string | undefined };
  }>('/api/v1/collections/:collection/documents', async (req) => {
    const collection = validateCollectionName(req.params.collection);
    authenticateApiRequest(req, runtime.apiKeys, 'documents:read', collection);

    const engine = runtime.requireEngine();
    const limits = runtime.getSettings().limits;

    let limit = limits.defaultListLimit;
    if (req.query.limit !== undefined) {
      const parsed = Number(req.query.limit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > limits.maxListLimit) {
        throw new ValidationError(
          `Query parameter "limit" must be an integer between 1 and ${limits.maxListLimit}.`
        );
      }
      limit = parsed;
    }

    return engine.listDocuments(collection, {
      cursor: req.query.cursor,
      limit,
    });
  });

  app.get<{
    Params: { collection: string; id: string };
    Querystring: { bypassCache?: string | undefined };
  }>('/api/v1/collections/:collection/documents/:id', async (req, reply) => {
    const collection = validateCollectionName(req.params.collection);
    authenticateApiRequest(req, runtime.apiKeys, 'documents:read', collection);

    const engine = runtime.requireEngine();
    const cacheControl = String(req.headers['cache-control'] ?? '').toLowerCase();
    const bypassCache =
      req.query.bypassCache === 'true' ||
      req.query.bypassCache === '1' ||
      cacheControl.includes('no-cache');

    const result = await engine.getDocument(collection, req.params.id, { bypassCache });
    if (!result) {
      return reply.status(404).send({
        error: {
          code: 'NOT_FOUND',
          message: `Document "${req.params.id}" not found in collection "${collection}".`,
          retryable: false,
        },
      });
    }

    const ifNoneMatch = normalizeIfMatchHeader(req.headers['if-none-match']);
    reply.header('ETag', `"${result.revision}"`);
    if (ifNoneMatch && ifNoneMatch === result.revision) {
      return reply.status(304).send();
    }

    return reply.status(200).send(result);
  });

  app.patch<{ Params: { collection: string; id: string } }>(
    '/api/v1/collections/:collection/documents/:id',
    async (req, reply) => {
      const collection = validateCollectionName(req.params.collection);
      authenticateApiRequest(req, runtime.apiKeys, 'documents:write', collection);

      const engine = runtime.requireEngine();
      const body = assertPlainJsonObject(req.body);
      const expectedRevision = normalizeIfMatchHeader(req.headers['if-match']);

      const result = await engine.patchDocument(collection, req.params.id, body, {
        expectedRevision,
      });
      reply.header('ETag', `"${result.revision}"`);
      return reply.status(200).send(result);
    }
  );

  app.put<{ Params: { collection: string; id: string } }>(
    '/api/v1/collections/:collection/documents/:id',
    async (req, reply) => {
      const collection = validateCollectionName(req.params.collection);
      authenticateApiRequest(req, runtime.apiKeys, 'documents:write', collection);

      const engine = runtime.requireEngine();
      const body = assertPlainJsonObject(req.body);
      const expectedRevision = normalizeIfMatchHeader(req.headers['if-match']);

      const result = await engine.replaceDocument(collection, req.params.id, body, {
        expectedRevision,
      });
      reply.header('ETag', `"${result.revision}"`);
      return reply.status(200).send(result);
    }
  );

  app.delete<{ Params: { collection: string; id: string } }>(
    '/api/v1/collections/:collection/documents/:id',
    async (req, reply) => {
      const collection = validateCollectionName(req.params.collection);
      authenticateApiRequest(req, runtime.apiKeys, 'documents:delete', collection);

      const engine = runtime.requireEngine();
      const expectedRevision = normalizeIfMatchHeader(req.headers['if-match']);

      const res = await engine.deleteDocument(collection, req.params.id, { expectedRevision });
      return reply.status(200).send({
        deleted: true,
        _id: req.params.id,
        ...(res.commitSha ? { commitSha: res.commitSha } : {}),
      });
    }
  );
}
