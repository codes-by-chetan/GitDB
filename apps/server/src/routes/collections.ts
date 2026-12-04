import { authenticateApiRequest } from '../middleware/auth.js';
import type { GitDBServerRuntime } from '../runtime.js';
import type { FastifyInstance } from 'fastify';
import { NotFoundError } from '@gitdb/core';
import { DEFAULT_DATABASE_NAME, validateCollectionName, validateDatabaseName } from '@gitdb/schema';

/**
 * Registers database, collection discovery, and schema inspection endpoints under `/api/v1`.
 */
export function registerCollectionRoutes(app: FastifyInstance, runtime: GitDBServerRuntime): void {
  const listCollectionsForDb = async (database: string, allowedCollections?: readonly string[]) => {
    const allCollections = await runtime.listCollectionsSummary(undefined, database);
    const allowedSet =
      allowedCollections && allowedCollections.length > 0 ? new Set(allowedCollections) : null;

    return allowedSet ? allCollections.filter((col) => allowedSet.has(col.name)) : allCollections;
  };

  app.get('/api/v1/databases', async (req) => {
    const keyRecord = authenticateApiRequest(req, runtime.apiKeys, 'collections:read');
    const allDatabases = await runtime.listDatabasesSummary();
    const allowedDbSet =
      keyRecord.databases && keyRecord.databases.length > 0 ? new Set(keyRecord.databases) : null;

    const visible = allowedDbSet
      ? allDatabases.filter((db) => allowedDbSet.has(db.name))
      : allDatabases;

    return { databases: visible };
  });

  app.get('/api/v1/collections', async (req) => {
    const keyRecord = authenticateApiRequest(
      req,
      runtime.apiKeys,
      'collections:read',
      undefined,
      DEFAULT_DATABASE_NAME
    );
    return {
      database: DEFAULT_DATABASE_NAME,
      collections: await listCollectionsForDb(DEFAULT_DATABASE_NAME, keyRecord.collections),
    };
  });

  app.get<{ Params: { db: string } }>('/api/v1/databases/:db/collections', async (req) => {
    const database = validateDatabaseName(req.params.db);
    const keyRecord = authenticateApiRequest(
      req,
      runtime.apiKeys,
      'collections:read',
      undefined,
      database
    );
    return {
      database,
      collections: await listCollectionsForDb(database, keyRecord.collections),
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
      schema: schema.toSerializableSchema(),
    };
  };

  app.get<{ Params: { collection: string } }>('/api/v1/collections/:collection/schema', (req) => {
    const collection = validateCollectionName(req.params.collection);
    authenticateApiRequest(
      req,
      runtime.apiKeys,
      'collections:read',
      collection,
      DEFAULT_DATABASE_NAME
    );
    return getSchemaHandler(DEFAULT_DATABASE_NAME, collection);
  });

  app.get<{ Params: { db: string; collection: string } }>(
    '/api/v1/databases/:db/collections/:collection/schema',
    (req) => {
      const database = validateDatabaseName(req.params.db);
      const collection = validateCollectionName(req.params.collection);
      authenticateApiRequest(req, runtime.apiKeys, 'collections:read', collection, database);
      return getSchemaHandler(database, collection);
    }
  );
}
