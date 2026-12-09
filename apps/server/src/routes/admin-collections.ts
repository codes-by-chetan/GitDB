import type { FastifyInstance } from 'fastify';
import {
  ConfigurationError,
  ConflictError,
  NotFoundError,
  ValidationError,
  type FieldProjectionInput,
  type PopulateInput,
} from '@gitdb/core';
import {
  DEFAULT_DATABASE_NAME,
  sanitizePayload,
  Schema,
  SchemaValidationError,
  validateCollectionName,
  validateDatabaseName,
} from '@gitdb/schema';
import type { ApiKeyScope } from '../auth/api-keys.js';
import { authenticateAdminRequest } from '../middleware/auth.js';
import type { GitDBServerRuntime } from '../runtime.js';

function assertObjectBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

/**
 * Registers Admin database, collection, schema, document inspection, and API key management routes.
 */
export function registerAdminCollectionAndKeyRoutes(
  app: FastifyInstance,
  runtime: GitDBServerRuntime
): void {
  // Logical databases
  app.get('/admin/databases', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    runtime.requireEngine();
    return {
      databases: await runtime.listDatabasesSummary(),
    };
  });

  app.post('/admin/databases', async (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const body = assertObjectBody(req.body);
    const name = validateDatabaseName(body['name']);
    const rawMode = body['schemaMode'];
    if (rawMode !== undefined && rawMode !== 'flex' && rawMode !== 'strict') {
      throw new ValidationError('schemaMode must be either "flex" or "strict".');
    }
    const database = await runtime.createDatabase(name, rawMode);
    runtime.recordLog('info', `Registered database "${name}"`);
    return reply.status(201).send({ database });
  });

  app.patch<{ Params: { db: string } }>('/admin/databases/:db', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    const name = validateDatabaseName(req.params.db);
    const body = assertObjectBody(req.body);
    const rawMode = body['schemaMode'];
    if (rawMode !== 'flex' && rawMode !== 'strict') {
      throw new ValidationError('schemaMode must be either "flex" or "strict".');
    }
    const database = await runtime.updateDatabaseSchemaMode(name, rawMode);
    runtime.recordLog('info', `Updated schemaMode for database "${name}" to "${rawMode}"`);
    return { database };
  });

  app.delete<{ Params: { db: string } }>('/admin/databases/:db', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();
    try {
      const deleted = await runtime.deleteDatabase(req.params.db);
      runtime.recordLog('info', `Removed empty database "${deleted.name}" from registry`);
      return deleted;
    } catch (err) {
      if (err instanceof ConfigurationError) {
        throw new ConflictError(err.message);
      }
      throw err;
    }
  });

  // Parameterized collection, schema & document admin routes (shared across default & /databases/:db)
  const registerScopedCollectionAdminRoutes = (basePrefix: string, hasDbParam: boolean): void => {
    const resolveDb = (params: { db?: string }): string =>
      hasDbParam ? validateDatabaseName(params.db) : DEFAULT_DATABASE_NAME;

    app.get<{ Params: { db?: string } }>(`${basePrefix}/collections`, async (req) => {
      authenticateAdminRequest(req, runtime.adminAuth, false);
      runtime.requireEngine();
      const database = resolveDb(req.params);
      const collections = await runtime.listCollectionsSummary(undefined, database);
      return {
        database,
        collections: collections.map((col) => ({
          ...col,
          schema: runtime.schemas.get(col.name, database)?.toSerializableSchema() ?? null,
        })),
      };
    });

    app.post<{ Params: { db?: string } }>(`${basePrefix}/collections`, async (req, reply) => {
      authenticateAdminRequest(req, runtime.adminAuth, true);
      runtime.requireEngine();

      const database = resolveDb(req.params);
      const body = assertObjectBody(req.body);
      const collection = validateCollectionName(body['collection']);
      const schemaInput = body['schema'] ?? {
        version: 1,
        strict: 'allow',
        timestamps: true,
        fields: {},
      };

      let schema: Schema;
      try {
        schema = Schema.fromJSON(schemaInput);
      } catch (err) {
        if (err instanceof SchemaValidationError) {
          throw new ValidationError(err.message, { issues: err.issues }, err);
        }
        throw err;
      }

      await runtime.saveCollectionSchema(collection, schema, database);
      return reply.status(201).send({
        database,
        collection,
        schema: schema.toSerializableSchema(),
      });
    });

    app.get<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/collections/:collection/schema`,
      (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, false);
        runtime.requireEngine();

        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);
        const schema = runtime.schemas.get(collection, database);
        if (!schema) {
          throw new NotFoundError(
            `No registered schema for collection "${collection}" in database "${database}".`
          );
        }
        return {
          database,
          collection,
          schema: schema.toSerializableSchema(),
        };
      }
    );

    app.put<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/collections/:collection/schema`,
      async (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, true);
        runtime.requireEngine();

        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);
        let schema: Schema;
        try {
          schema = Schema.fromJSON(req.body);
        } catch (err) {
          if (err instanceof SchemaValidationError) {
            throw new ValidationError(err.message, { issues: err.issues }, err);
          }
          throw err;
        }

        await runtime.saveCollectionSchema(collection, schema, database);
        return {
          database,
          collection,
          schema: schema.toSerializableSchema(),
        };
      }
    );

    app.get<{
      Params: { db?: string; collection: string };
      Querystring: { cursor?: string | undefined; limit?: string | undefined };
    }>(`${basePrefix}/collections/:collection/documents`, async (req) => {
      authenticateAdminRequest(req, runtime.adminAuth, false);
      const engine = runtime.requireEngine();
      const database = resolveDb(req.params);
      const collection = validateCollectionName(req.params.collection);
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

      return engine.listDocuments(collection, { database, cursor: req.query.cursor, limit });
    });

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/collections/:collection/documents`,
      async (req, reply) => {
        authenticateAdminRequest(req, runtime.adminAuth, true);
        const engine = runtime.requireEngine();
        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);
        const cleanBody = sanitizePayload(assertObjectBody(req.body), {
          maxDepth: runtime.getSettings().limits.maxNestingDepth,
        });

        const created = await engine.createDocument(collection, cleanBody, { database });
        return reply.status(201).send(created);
      }
    );

    app.get<{ Params: { db?: string; collection: string; id: string } }>(
      `${basePrefix}/collections/:collection/documents/:id`,
      async (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, false);
        const engine = runtime.requireEngine();
        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);
        const doc = await engine.getDocument(collection, req.params.id, {
          database,
          bypassCache: true,
        });
        if (!doc) {
          throw new NotFoundError(`Document "${req.params.id}" not found.`);
        }
        return doc;
      }
    );

    app.patch<{ Params: { db?: string; collection: string; id: string } }>(
      `${basePrefix}/collections/:collection/documents/:id`,
      async (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, true);
        const engine = runtime.requireEngine();
        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);

        const cleanBody = sanitizePayload(assertObjectBody(req.body), {
          maxDepth: runtime.getSettings().limits.maxNestingDepth,
        });
        const expectedRevision =
          (typeof req.headers['if-match'] === 'string'
            ? req.headers['if-match'].replace(/^W\/|"/g, '').trim()
            : undefined) ||
          (typeof cleanBody['revision'] === 'string' ? cleanBody['revision'] : undefined);

        const patchPayload = { ...cleanBody };
        delete patchPayload['revision'];

        return engine.patchDocument(collection, req.params.id, patchPayload, {
          database,
          expectedRevision,
        });
      }
    );

    app.put<{ Params: { db?: string; collection: string; id: string } }>(
      `${basePrefix}/collections/:collection/documents/:id`,
      async (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, true);
        const engine = runtime.requireEngine();
        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);

        const cleanBody = sanitizePayload(assertObjectBody(req.body), {
          maxDepth: runtime.getSettings().limits.maxNestingDepth,
        });
        const expectedRevision =
          typeof req.headers['if-match'] === 'string'
            ? req.headers['if-match'].replace(/^W\/|"/g, '').trim()
            : undefined;

        return engine.replaceDocument(collection, req.params.id, cleanBody, {
          database,
          expectedRevision,
        });
      }
    );

    app.delete<{ Params: { db?: string; collection: string; id: string } }>(
      `${basePrefix}/collections/:collection/documents/:id`,
      async (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, true);
        const engine = runtime.requireEngine();
        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);

        const expectedRevision =
          typeof req.headers['if-match'] === 'string'
            ? req.headers['if-match'].replace(/^W\/|"/g, '').trim()
            : undefined;

        const res = await engine.deleteDocument(collection, req.params.id, {
          database,
          expectedRevision,
        });
        return {
          deleted: true,
          _id: req.params.id,
          ...(res.commitSha ? { commitSha: res.commitSha } : {}),
        };
      }
    );

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/collections/:collection/find`,
      async (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, true);
        const engine = runtime.requireEngine();
        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);
        const limits = runtime.getSettings().limits;
        const body = req.body ? assertObjectBody(req.body) : {};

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

        return engine.findDocuments(collection, {
          database,
          filter: body['filter'] ?? {},
          projection: (body['projection'] ?? body['select']) as FieldProjectionInput | undefined,
          sort: body['sort'],
          limit,
          skip,
          cursor: typeof body['cursor'] === 'string' ? body['cursor'] : undefined,
          populate: body['populate'] as PopulateInput | undefined,
          bypassCache: true,
        });
      }
    );

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/collections/:collection/count`,
      async (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, true);
        const engine = runtime.requireEngine();
        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);
        const body = req.body ? assertObjectBody(req.body) : {};

        return engine.countDocuments(collection, {
          database,
          filter: body['filter'] ?? {},
          bypassCache: true,
        });
      }
    );

    app.post<{ Params: { db?: string; collection: string } }>(
      `${basePrefix}/collections/:collection/validate`,
      async (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, true);
        const engine = runtime.requireEngine();
        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);
        const rawBody = req.body ? assertObjectBody(req.body) : {};
        const cursor = typeof rawBody['cursor'] === 'string' ? rawBody['cursor'] : undefined;
        const maxDocuments =
          typeof rawBody['maxDocuments'] === 'number' ? rawBody['maxDocuments'] : undefined;

        return engine.auditCollectionSchema(collection, {
          database,
          cursor,
          maxDocuments,
        });
      }
    );

    app.post<{ Params: { db?: string; collection: string }; Querystring: { dryRun?: string } }>(
      `${basePrefix}/collections/:collection/indexes/rebuild`,
      async (req) => {
        authenticateAdminRequest(req, runtime.adminAuth, true);
        runtime.requireEngine();
        const database = resolveDb(req.params);
        const collection = validateCollectionName(req.params.collection);
        const rawBody = req.body ? assertObjectBody(req.body) : {};
        const bodyDryRun = rawBody['dryRun'] === true;
        const dryRun = req.query.dryRun === 'true' || req.query.dryRun === '1' || bodyDryRun;

        const res = await runtime.rebuildCollectionIndexes(collection, {
          database,
          dryRun,
        });
        if (!dryRun && res.rebuilt) {
          runtime.recordLog(
            'info',
            `Rebuilt unique indexes on ${database}.${collection} (added ${res.missingMarkers.length}, removed ${res.staleMarkers.length})`
          );
        }
        return res;
      }
    );
  };

  registerScopedCollectionAdminRoutes('/admin', false);
  registerScopedCollectionAdminRoutes('/admin/databases/:db', true);

  // Scoped Application API Keys
  app.get('/admin/api-keys', (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, false);
    return {
      keys: runtime.apiKeys.listSummaries(),
    };
  });

  app.post('/admin/api-keys', async (req, reply) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();

    const body = assertObjectBody(req.body);
    const created = await runtime.createApiKey({
      name: typeof body['name'] === 'string' ? body['name'] : '',
      scopes: Array.isArray(body['scopes']) ? (body['scopes'] as ApiKeyScope[]) : [],
      databases: Array.isArray(body['databases']) ? (body['databases'] as string[]) : undefined,
      collections: Array.isArray(body['collections'])
        ? (body['collections'] as string[])
        : undefined,
      expiresAt: typeof body['expiresAt'] === 'string' ? body['expiresAt'] : undefined,
    });

    const summary = runtime.apiKeys.listSummaries().find((k) => k.id === created.record.id);
    runtime.recordLog(
      'info',
      `Issued scoped API key "${created.record.name}" (${created.record.prefix})`
    );

    return reply.status(201).send({
      key: summary,
      plaintextKey: created.plaintextKey,
    });
  });

  app.post<{ Params: { id: string } }>('/admin/api-keys/:id/rotate', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();

    try {
      const rotated = await runtime.rotateApiKey(req.params.id);
      const summary = runtime.apiKeys.listSummaries().find((k) => k.id === rotated.record.id);
      runtime.recordLog('info', `Rotated API key ${req.params.id} -> ${rotated.record.prefix}`);
      return {
        key: summary,
        plaintextKey: rotated.plaintextKey,
      };
    } catch (err) {
      if (err instanceof ConfigurationError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }
  });

  app.post<{ Params: { id: string } }>('/admin/api-keys/:id/revoke', async (req) => {
    authenticateAdminRequest(req, runtime.adminAuth, true);
    runtime.requireEngine();

    try {
      const revoked = await runtime.revokeApiKey(req.params.id);
      const summary = runtime.apiKeys.listSummaries().find((k) => k.id === revoked.id);
      runtime.recordLog('info', `Revoked API key ${revoked.id} (${revoked.prefix})`);
      return {
        key: summary,
      };
    } catch (err) {
      if (err instanceof ConfigurationError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }
  });
}
