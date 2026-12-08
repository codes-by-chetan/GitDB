import { authenticateApiRequest, parseBasicAuthCredentials } from '../middleware/auth.js';
import type { GitDBServerRuntime } from '../runtime.js';
import type { FastifyInstance } from 'fastify';
import { NotFoundError, UnauthorizedError, ValidationError } from '@gitdb/core';
import {
  DEFAULT_DATABASE_NAME,
  Schema,
  SchemaValidationError,
  validateCollectionName,
  validateDatabaseName,
} from '@gitdb/schema';

/**
 * Registers database, collection discovery, and schema inspection endpoints under `/api/v1`.
 */
export function registerCollectionRoutes(app: FastifyInstance, runtime: GitDBServerRuntime): void {
  app.post('/api/v1/auth/token', async (req) => {
    const basic = parseBasicAuthCredentials(req.headers.authorization);
    const body =
      typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const username =
      typeof body['username'] === 'string' && body['username'].trim()
        ? body['username'].trim()
        : basic?.username;
    const password =
      typeof body['password'] === 'string' && body['password'] ? body['password'] : basic?.password;

    if (!username || !password) {
      throw new UnauthorizedError('Database username and password are required.');
    }

    const authDatabase =
      typeof body['authDatabase'] === 'string' && body['authDatabase'].trim()
        ? body['authDatabase'].trim()
        : typeof req.headers['x-gitdb-auth-database'] === 'string' &&
            req.headers['x-gitdb-auth-database'].trim()
          ? req.headers['x-gitdb-auth-database'].trim()
          : undefined;
    const expiresInSeconds =
      typeof body['expiresInSeconds'] === 'number' && Number.isFinite(body['expiresInSeconds'])
        ? body['expiresInSeconds']
        : undefined;

    return runtime.issueDbUserToken({
      username,
      password,
      authDatabase,
      expiresInSeconds,
    });
  });

  const listCollectionsForDb = async (database: string, allowedCollections?: readonly string[]) => {
    const allCollections = await runtime.listCollectionsSummary(undefined, database);
    const allowedSet =
      allowedCollections && allowedCollections.length > 0 ? new Set(allowedCollections) : null;

    return allowedSet ? allCollections.filter((col) => allowedSet.has(col.name)) : allCollections;
  };

  app.get('/api/v1/databases', async (req) => {
    const principal = await authenticateApiRequest(req, runtime, {
      scope: 'collections:read',
      action: 'listCollections',
    });
    const allDatabases = await runtime.listDatabasesSummary();
    const allowedDbSet =
      principal.databases && principal.databases.length > 0 ? new Set(principal.databases) : null;

    const visible = allowedDbSet
      ? allDatabases.filter((db) => allowedDbSet.has(db.name))
      : allDatabases;

    return { databases: visible };
  });

  app.get('/api/v1/collections', async (req) => {
    const principal = await authenticateApiRequest(req, runtime, {
      scope: 'collections:read',
      action: 'listCollections',
      database: DEFAULT_DATABASE_NAME,
    });
    return {
      database: DEFAULT_DATABASE_NAME,
      collections: await listCollectionsForDb(DEFAULT_DATABASE_NAME, principal.collections),
    };
  });

  app.get<{ Params: { db: string } }>('/api/v1/databases/:db/collections', async (req) => {
    const database = validateDatabaseName(req.params.db);
    const principal = await authenticateApiRequest(req, runtime, {
      scope: 'collections:read',
      action: 'listCollections',
      database,
    });
    return {
      database,
      collections: await listCollectionsForDb(database, principal.collections),
    };
  });

  const getSchemaHandler = (database: string, rawCollection: string) => {
    const validDb = validateDatabaseName(database);
    const collection = validateCollectionName(rawCollection);
    const schema = runtime.schemas.get(collection, validDb);
    if (!schema) {
      throw new NotFoundError(
        `No registered schema found for collection "${collection}" in database "${validDb}".`
      );
    }
    return {
      database: validDb,
      collection,
      revision: runtime.hydrator.getSchemaRevision(collection, validDb),
      schema: schema.toSerializableSchema(),
    };
  };

  const syncSchemaHandler = async (
    database: string,
    rawCollection: string,
    rawBody: unknown,
    options: {
      strategy?: string | undefined;
      onlyIfMissing?: string | undefined;
      ifMatch?: string | undefined;
      ifNoneMatch?: string | undefined;
    }
  ) => {
    const validDb = validateDatabaseName(database);
    const collection = validateCollectionName(rawCollection);
    if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
      throw new ValidationError('Schema synchronization payload must be a JSON object.');
    }
    const rec = rawBody as Record<string, unknown>;
    const schemaInput =
      typeof rec['schema'] === 'object' && rec['schema'] !== null && !Array.isArray(rec['schema'])
        ? rec['schema']
        : rec;

    let schema: Schema;
    try {
      schema = Schema.fromJSON(schemaInput);
    } catch (err) {
      if (err instanceof SchemaValidationError) {
        throw new ValidationError(err.message, { issues: err.issues }, err);
      }
      throw err;
    }

    const strategyRaw =
      options.strategy ??
      (typeof rec['strategy'] === 'string' ? rec['strategy'] : undefined) ??
      (options.onlyIfMissing === 'true' || options.ifNoneMatch === '*'
        ? 'create-if-missing'
        : 'update');
    if (strategyRaw !== 'create-if-missing' && strategyRaw !== 'update') {
      throw new ValidationError('Schema sync strategy must be "create-if-missing" or "update".');
    }

    const expectedRevision = options.ifMatch
      ? options.ifMatch.replace(/^W\/|"/g, '').trim() || undefined
      : undefined;

    return runtime.syncCollectionSchema(collection, schema, validDb, {
      strategy: strategyRaw,
      expectedRevision,
    });
  };

  app.get<{ Params: { collection: string } }>(
    '/api/v1/collections/:collection/schema',
    async (req) => {
      const collection = validateCollectionName(req.params.collection);
      await authenticateApiRequest(req, runtime, {
        scope: 'collections:read',
        action: 'listCollections',
        collection,
        database: DEFAULT_DATABASE_NAME,
      });
      return getSchemaHandler(DEFAULT_DATABASE_NAME, collection);
    }
  );

  app.get<{ Params: { db: string; collection: string } }>(
    '/api/v1/databases/:db/collections/:collection/schema',
    async (req) => {
      const database = validateDatabaseName(req.params.db);
      const collection = validateCollectionName(req.params.collection);
      await authenticateApiRequest(req, runtime, {
        scope: 'collections:read',
        action: 'listCollections',
        collection,
        database,
      });
      return getSchemaHandler(database, collection);
    }
  );

  app.put<{
    Params: { collection: string };
    Querystring: { strategy?: string | undefined; onlyIfMissing?: string | undefined };
  }>('/api/v1/collections/:collection/schema', async (req, reply) => {
    const collection = validateCollectionName(req.params.collection);
    await authenticateApiRequest(req, runtime, {
      scope: 'schemas:write',
      action: 'modifySchema',
      collection,
      database: DEFAULT_DATABASE_NAME,
    });
    const result = await syncSchemaHandler(DEFAULT_DATABASE_NAME, collection, req.body, {
      strategy: req.query.strategy,
      onlyIfMissing: req.query.onlyIfMissing,
      ifMatch: typeof req.headers['if-match'] === 'string' ? req.headers['if-match'] : undefined,
      ifNoneMatch:
        typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined,
    });
    return reply.status(result.status === 'created' ? 201 : 200).send(result);
  });

  app.put<{
    Params: { db: string; collection: string };
    Querystring: { strategy?: string | undefined; onlyIfMissing?: string | undefined };
  }>('/api/v1/databases/:db/collections/:collection/schema', async (req, reply) => {
    const database = validateDatabaseName(req.params.db);
    const collection = validateCollectionName(req.params.collection);
    await authenticateApiRequest(req, runtime, {
      scope: 'schemas:write',
      action: 'modifySchema',
      collection,
      database,
    });
    const result = await syncSchemaHandler(database, collection, req.body, {
      strategy: req.query.strategy,
      onlyIfMissing: req.query.onlyIfMissing,
      ifMatch: typeof req.headers['if-match'] === 'string' ? req.headers['if-match'] : undefined,
      ifNoneMatch:
        typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined,
    });
    return reply.status(result.status === 'created' ? 201 : 200).send(result);
  });
}
