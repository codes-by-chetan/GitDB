import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ValidationError,
  type FieldProjectionInput,
  type PopulateInput,
  type PopulatePathSpec,
} from '@gitdb/core';
import { DEFAULT_DATABASE_NAME, validateCollectionName, validateDatabaseName } from '@gitdb/schema';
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

function parseQueryPopulate(raw: unknown): PopulateInput | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (Array.isArray(raw)) {
    const out: Array<string | PopulatePathSpec> = [];
    for (const item of raw) {
      if (typeof item !== 'string') {
        throw new ValidationError('Invalid populate query parameter.');
      }
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          throw new ValidationError('Invalid JSON in populate query parameter.');
        }
        if (Array.isArray(parsed)) {
          for (const p of parsed) {
            out.push(p as string | PopulatePathSpec);
          }
        } else {
          out.push(parsed as PopulatePathSpec);
        }
      } else {
        out.push(trimmed);
      }
    }
    return out.length > 0 ? out : undefined;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        return JSON.parse(trimmed) as PopulateInput;
      } catch {
        throw new ValidationError('Invalid JSON in populate query parameter.');
      }
    }
    return trimmed;
  }
  throw new ValidationError('Invalid populate query parameter.');
}

function makeAuthorizePopulateTarget(
  req: FastifyRequest,
  runtime: GitDBServerRuntime
): (target: { database: string; collection: string }) => Promise<void> {
  return async (target) => {
    await authenticateApiRequest(req, runtime, {
      scope: 'documents:read',
      action: 'find',
      collection: target.collection,
      database: target.database,
    });
  };
}

/**
 * Registers REST CRUD endpoints under `/api/v1/collections/:collection/documents` and
 * `/api/v1/databases/:db/collections/:collection/documents`.
 */
export function registerDocumentRoutes(app: FastifyInstance, runtime: GitDBServerRuntime): void {
  const registerForBase = (basePrefix: string, hasDbParam: boolean): void => {
    const resolveTarget = (params: { db?: string; collection: string }) => ({
      database: hasDbParam ? validateDatabaseName(params.db) : DEFAULT_DATABASE_NAME,
      collection: validateCollectionName(params.collection),
    });

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/documents`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:write',
          action: 'insert',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const body = assertPlainJsonObject(req.body);
        const idempotencyKey = normalizeIdempotencyKey(req);

        const result = await engine.createDocument(collection, body, { database, idempotencyKey });
        reply.header('ETag', `"${result.revision}"`);
        return reply.status(201).send(result);
      }
    );

    app.get<{
      Params: { db?: string; collection: string };
      Querystring: { cursor?: string | undefined; limit?: string | undefined };
    }>(`${basePrefix}/documents`, async (req) => {
      const { database, collection } = resolveTarget(req.params);
      await authenticateApiRequest(req, runtime, {
        scope: 'documents:read',
        action: 'find',
        collection,
        database,
      });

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
        database,
        cursor: req.query.cursor,
        limit,
      });
    });

    app.get<{
      Params: { db?: string; collection: string; id: string };
      Querystring: {
        bypassCache?: string | undefined;
        populate?: string | string[] | undefined;
      };
    }>(`${basePrefix}/documents/:id`, async (req, reply) => {
      const { database, collection } = resolveTarget(req.params);
      await authenticateApiRequest(req, runtime, {
        scope: 'documents:read',
        action: 'find',
        collection,
        database,
      });

      const engine = runtime.requireEngine();
      const cacheControl = String(req.headers['cache-control'] ?? '').toLowerCase();
      const bypassCache =
        req.query.bypassCache === 'true' ||
        req.query.bypassCache === '1' ||
        cacheControl.includes('no-cache');
      const populate = parseQueryPopulate(req.query.populate);

      const result = await engine.getDocument(collection, req.params.id, {
        database,
        bypassCache,
        populate,
        authorizePopulateTarget: makeAuthorizePopulateTarget(req, runtime),
      });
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
      if (populate === undefined && ifNoneMatch && ifNoneMatch === result.revision) {
        return reply.status(304).send();
      }

      return reply.status(200).send(result);
    });

    app.get<{
      Params: { db?: string; collection: string; id: string; childCollection: string };
      Querystring: {
        childDatabase?: string | undefined;
        field?: string | undefined;
        cursor?: string | undefined;
        limit?: string | undefined;
        includeValues?: string | undefined;
        bypassCache?: string | undefined;
        populate?: string | string[] | undefined;
      };
    }>(`${basePrefix}/documents/:id/references/:childCollection`, async (req, reply) => {
      const { database, collection } = resolveTarget(req.params);
      const childDatabase = req.query.childDatabase
        ? validateDatabaseName(req.query.childDatabase)
        : database;
      const childCollection = validateCollectionName(req.params.childCollection);

      await authenticateApiRequest(req, runtime, {
        scope: 'documents:read',
        action: 'find',
        collection,
        database,
      });
      await authenticateApiRequest(req, runtime, {
        scope: 'documents:read',
        action: 'find',
        collection: childCollection,
        database: childDatabase,
      });

      const engine = runtime.requireEngine();
      const limits = runtime.getSettings().limits;
      let limit: number | undefined;
      if (req.query.limit !== undefined) {
        const parsed = Number(req.query.limit);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > limits.maxListLimit) {
          throw new ValidationError(
            `Query "limit" must be an integer between 1 and ${limits.maxListLimit}.`
          );
        }
        limit = parsed;
      }

      const includeValues = req.query.includeValues === 'true' || req.query.includeValues === '1';
      const bypassCache = req.query.bypassCache === 'true' || req.query.bypassCache === '1';
      const populate = parseQueryPopulate(req.query.populate);

      const page = await engine.listReferencingDocuments(
        collection,
        req.params.id,
        childCollection,
        {
          database,
          childDatabase,
          field: req.query.field,
          cursor: req.query.cursor,
          limit,
          includeValues,
          bypassCache,
          populate,
          authorizePopulateTarget: makeAuthorizePopulateTarget(req, runtime),
        }
      );
      return reply.status(200).send(page);
    });

    app.patch<{ Params: { db?: string; collection: string; id: string } }>(
      `${basePrefix}/documents/:id`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:write',
          action: 'update',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const body = assertPlainJsonObject(req.body);
        const expectedRevision = normalizeIfMatchHeader(req.headers['if-match']);

        const result = await engine.patchDocument(collection, req.params.id, body, {
          database,
          expectedRevision,
        });
        reply.header('ETag', `"${result.revision}"`);
        return reply.status(200).send(result);
      }
    );

    app.put<{ Params: { db?: string; collection: string; id: string } }>(
      `${basePrefix}/documents/:id`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:write',
          action: 'update',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const body = assertPlainJsonObject(req.body);
        const expectedRevision = normalizeIfMatchHeader(req.headers['if-match']);

        const result = await engine.replaceDocument(collection, req.params.id, body, {
          database,
          expectedRevision,
        });
        reply.header('ETag', `"${result.revision}"`);
        return reply.status(200).send(result);
      }
    );

    app.delete<{ Params: { db?: string; collection: string; id: string } }>(
      `${basePrefix}/documents/:id`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:delete',
          action: 'remove',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const expectedRevision = normalizeIfMatchHeader(req.headers['if-match']);

        const res = await engine.deleteDocument(collection, req.params.id, {
          database,
          expectedRevision,
        });
        return reply.status(200).send({
          deleted: true,
          _id: req.params.id,
          ...(res.commitSha ? { commitSha: res.commitSha } : {}),
        });
      }
    );

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/lookup`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:read',
          action: 'find',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const limits = runtime.getSettings().limits;
        const body = assertPlainJsonObject(req.body);
        const filter = assertPlainJsonObject(body['filter']);
        const uniqueOnly = body['uniqueOnly'] === true;
        const bypassCache = body['bypassCache'] === true;
        const populate = body['populate'] as PopulateInput | undefined;
        const cursor = typeof body['cursor'] === 'string' ? body['cursor'] : undefined;
        const authorizePopulateTarget = makeAuthorizePopulateTarget(req, runtime);

        let limit: number | undefined;
        if (body['limit'] !== undefined) {
          const parsed = Number(body['limit']);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > limits.maxListLimit) {
            throw new ValidationError(
              `Field "limit" must be an integer between 1 and ${limits.maxListLimit}.`
            );
          }
          limit = parsed;
        }

        if (uniqueOnly) {
          const hit = await engine.findByUniqueKey(collection, filter, {
            database,
            bypassCache,
            populate,
            authorizePopulateTarget,
          });
          if (!hit) {
            return reply.status(404).send({
              error: {
                code: 'NOT_FOUND',
                message: `No document matched unique lookup in collection "${collection}".`,
                retryable: false,
              },
            });
          }
          reply.header('ETag', `"${hit.revision}"`);
          return reply.status(200).send({
            document: hit.document,
            revision: hit.revision,
            path: hit.path,
            ...(hit.commitSha !== undefined ? { commitSha: hit.commitSha } : {}),
            indexName: hit.indexName,
            indexType: 'unique',
          });
        }

        const result = await engine.lookupDocuments(collection, {
          database,
          filter,
          cursor,
          limit,
          bypassCache,
          populate,
          authorizePopulateTarget,
        });
        return reply.status(200).send(result);
      }
    );

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/find`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:read',
          action: 'find',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const limits = runtime.getSettings().limits;
        const body = assertPlainJsonObject(req.body ?? {});
        const bypassCache = body['bypassCache'] === true;
        const cursor = typeof body['cursor'] === 'string' ? body['cursor'] : undefined;
        const projection = (body['projection'] ?? body['select']) as
          FieldProjectionInput | undefined;
        const populate = body['populate'] as PopulateInput | undefined;
        const authorizePopulateTarget = makeAuthorizePopulateTarget(req, runtime);

        let limit: number | undefined;
        if (body['limit'] !== undefined) {
          const parsed = Number(body['limit']);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > limits.maxListLimit) {
            throw new ValidationError(
              `Field "limit" must be an integer between 1 and ${limits.maxListLimit}.`
            );
          }
          limit = parsed;
        }

        let skip: number | undefined;
        if (body['skip'] !== undefined) {
          const parsed = Number(body['skip']);
          if (!Number.isInteger(parsed) || parsed < 0) {
            throw new ValidationError('Field "skip" must be a non-negative integer.');
          }
          skip = parsed;
        }

        const result = await engine.findDocuments(collection, {
          database,
          filter: body['filter'] ?? {},
          projection,
          sort: body['sort'],
          limit,
          skip,
          cursor,
          bypassCache,
          populate,
          authorizePopulateTarget,
        });
        return reply.status(200).send(result);
      }
    );

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/count`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:read',
          action: 'find',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const body = assertPlainJsonObject(req.body ?? {});
        const result = await engine.countDocuments(collection, {
          database,
          filter: body['filter'] ?? {},
          bypassCache: body['bypassCache'] === true,
        });
        return reply.status(200).send(result);
      }
    );

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/insert-many`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:write',
          action: 'insert',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const body = assertPlainJsonObject(req.body);
        if (!Array.isArray(body['documents'])) {
          throw new ValidationError('Field "documents" must be a JSON array.');
        }

        const result = await engine.insertManyDocuments(collection, body['documents'], {
          database,
        });
        return reply.status(201).send(result);
      }
    );

    const handleUpdateOne = async (
      req: FastifyRequest<{ Params: { db?: string; collection: string } }>,
      reply: FastifyReply
    ) => {
      const { database, collection } = resolveTarget(req.params);
      await authenticateApiRequest(req, runtime, {
        scope: 'documents:write',
        action: 'update',
        collection,
        database,
      });

      const engine = runtime.requireEngine();
      const body = assertPlainJsonObject(req.body);
      const expectedRevision = normalizeIfMatchHeader(req.headers['if-match']);
      const returnDocument =
        body['returnDocument'] === 'before' || body['returnDocument'] === 'after'
          ? body['returnDocument']
          : 'after';
      const populate = body['populate'] as PopulateInput | undefined;

      const result = await engine.updateOneByFilter(
        collection,
        body['filter'] ?? {},
        body['update'],
        {
          database,
          upsert: body['upsert'] === true,
          returnDocument,
          expectedRevision,
          populate,
          authorizePopulateTarget: makeAuthorizePopulateTarget(req, runtime),
          bypassCache: body['bypassCache'] === true,
        }
      );

      if (result.document?.revision) {
        reply.header('ETag', `"${result.document.revision}"`);
      }
      return reply.status(200).send(result);
    };

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/update-one`,
      handleUpdateOne
    );
    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/find-one-and-update`,
      handleUpdateOne
    );

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/update-many`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:write',
          action: 'update',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const body = assertPlainJsonObject(req.body);
        const result = await engine.updateManyByFilter(
          collection,
          body['filter'] ?? {},
          body['update'],
          { database }
        );
        return reply.status(200).send(result);
      }
    );

    const handleDeleteOne = async (
      req: FastifyRequest<{ Params: { db?: string; collection: string } }>,
      reply: FastifyReply
    ) => {
      const { database, collection } = resolveTarget(req.params);
      await authenticateApiRequest(req, runtime, {
        scope: 'documents:delete',
        action: 'remove',
        collection,
        database,
      });

      const engine = runtime.requireEngine();
      const body = assertPlainJsonObject(req.body ?? {});
      const expectedRevision = normalizeIfMatchHeader(req.headers['if-match']);
      const result = await engine.deleteOneByFilter(collection, body['filter'] ?? {}, {
        database,
        expectedRevision,
      });
      return reply.status(200).send(result);
    };

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/delete-one`,
      handleDeleteOne
    );
    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/find-one-and-delete`,
      handleDeleteOne
    );

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/delete-many`,
      async (req, reply) => {
        const { database, collection } = resolveTarget(req.params);
        await authenticateApiRequest(req, runtime, {
          scope: 'documents:delete',
          action: 'remove',
          collection,
          database,
        });

        const engine = runtime.requireEngine();
        const body = assertPlainJsonObject(req.body ?? {});
        const result = await engine.deleteManyByFilter(collection, body['filter'] ?? {}, {
          database,
        });
        return reply.status(200).send(result);
      }
    );
  };

  registerForBase('/api/v1/collections/:collection', false);
  registerForBase('/api/v1/databases/:db/collections/:collection', true);
}
