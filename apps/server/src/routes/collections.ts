import { authenticateApiRequest } from '../middleware/auth.js';
import type { GitDBServerRuntime } from '../runtime.js';
import type { FastifyInstance } from 'fastify';
import { NotFoundError } from '@gitdb/core';
import { validateCollectionName } from '@gitdb/schema';

/**
 * Registers collection discovery and collection schema inspection endpoints under `/api/v1`.
 */
export function registerCollectionRoutes(app: FastifyInstance, runtime: GitDBServerRuntime): void {
  app.get('/api/v1/collections', async (req) => {
    const keyRecord = authenticateApiRequest(req, runtime.apiKeys, 'collections:read');
    const allCollections = await runtime.listCollectionsSummary();

    const allowedSet =
      keyRecord.collections && keyRecord.collections.length > 0
        ? new Set(keyRecord.collections)
        : null;

    const visible = allowedSet
      ? allCollections.filter((col) => allowedSet.has(col.name))
      : allCollections;

    return { collections: visible };
  });

  app.get<{ Params: { collection: string } }>('/api/v1/collections/:collection/schema', (req) => {
    const collection = validateCollectionName(req.params.collection);
    authenticateApiRequest(req, runtime.apiKeys, 'collections:read', collection);

    const schema = runtime.schemas.get(collection);
    if (!schema) {
      throw new NotFoundError(`No registered schema found for collection "${collection}".`);
    }

    return {
      collection,
      schema: schema.toSerializableSchema(),
    };
  });
}
