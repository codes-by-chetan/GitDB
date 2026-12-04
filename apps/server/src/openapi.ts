/**
 * Generates an OpenAPI 3.1.0 specification covering GitDB's `/health/*` and `/api/v1/*` surface.
 */
export function buildOpenApiSpec(serverUrl = '/'): Record<string, unknown> {
  const errorSchemaRef = { $ref: '#/components/schemas/PublicError' };
  const errorResponse = (description: string): Record<string, unknown> => ({
    description,
    content: {
      'application/json': {
        schema: errorSchemaRef,
      },
    },
  });

  const apiKeySecurity = [{ BearerAuth: [] }, { ApiKeyHeader: [] }];

  return {
    openapi: '3.1.0',
    info: {
      title: 'GitDB REST API',
      version: '0.1.0',
      description:
        'Self-hosted, GitHub-backed JSON document database REST API with strict schema validation and optimistic concurrency control.',
    },
    servers: [{ url: serverUrl }],
    tags: [
      { name: 'Health', description: 'Liveness and readiness probes' },
      { name: 'Databases', description: 'Logical database discovery' },
      { name: 'Collections', description: 'Collection discovery and schema inspection' },
      { name: 'Documents', description: 'JSON document CRUD with ETag / If-Match' },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Scoped GitDB API key passed as Authorization: Bearer gdb_live_...',
        },
        ApiKeyHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'X-GitDB-API-Key',
          description: 'Scoped GitDB API key passed via X-GitDB-API-Key header',
        },
      },
      schemas: {
        PublicError: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message', 'retryable'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                retryable: { type: 'boolean' },
                details: { type: 'object', additionalProperties: true },
              },
            },
          },
        },
        DocumentEnvelope: {
          type: 'object',
          required: ['document', 'revision', 'path'],
          properties: {
            document: { type: 'object', additionalProperties: true },
            revision: { type: 'string' },
            path: { type: 'string' },
          },
        },
      },
    },
    paths: {
      '/health/live': {
        get: {
          tags: ['Health'],
          summary: 'Liveness probe',
          responses: {
            '200': { description: 'Process is alive' },
          },
        },
      },
      '/health/ready': {
        get: {
          tags: ['Health'],
          summary: 'Readiness probe',
          responses: {
            '200': { description: 'Repository hydrated and server ready' },
            '503': { description: 'Awaiting GitHub setup, degraded, or draining' },
          },
        },
      },
      '/api/v1/openapi.json': {
        get: {
          tags: ['Health'],
          summary: 'OpenAPI 3.1 document',
          responses: {
            '200': { description: 'OpenAPI specification JSON' },
          },
        },
      },
      '/api/v1/databases': {
        get: {
          tags: ['Databases'],
          summary: 'List accessible logical databases',
          security: apiKeySecurity,
          responses: {
            '200': { description: 'Accessible databases summary' },
            '401': errorResponse('Missing or invalid API key'),
            '403': errorResponse('Insufficient scope'),
            '503': errorResponse('Server not ready'),
          },
        },
      },
      '/api/v1/databases/{db}/collections': {
        get: {
          tags: ['Collections'],
          summary: 'List collections within a logical database',
          security: apiKeySecurity,
          parameters: [{ name: 'db', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Accessible collections summary for database' },
            '401': errorResponse('Missing or invalid API key'),
            '403': errorResponse('Insufficient scope or database authorization'),
            '503': errorResponse('Server not ready'),
          },
        },
      },
      '/api/v1/collections': {
        get: {
          tags: ['Collections'],
          summary: 'List collections',
          security: apiKeySecurity,
          responses: {
            '200': { description: 'Accessible collections summary' },
            '401': errorResponse('Missing or invalid API key'),
            '403': errorResponse('Insufficient scope'),
            '429': errorResponse('Client rate limit exceeded'),
            '503': errorResponse('Server not ready'),
          },
        },
      },
      '/api/v1/collections/{collection}/schema': {
        get: {
          tags: ['Collections'],
          summary: 'Get collection schema definition',
          security: apiKeySecurity,
          parameters: [
            { name: 'collection', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: 'Active collection schema' },
            '401': errorResponse('Unauthorized'),
            '403': errorResponse('Forbidden'),
            '404': errorResponse('Schema not registered'),
            '422': errorResponse('Invalid collection name'),
            '503': errorResponse('Server not ready'),
          },
        },
      },
      '/api/v1/collections/{collection}/documents': {
        get: {
          tags: ['Documents'],
          summary: 'List document references with cursor pagination',
          security: apiKeySecurity,
          parameters: [
            { name: 'collection', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'cursor', in: 'query', schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: 'Bounded page of document references' },
            '401': errorResponse('Unauthorized'),
            '403': errorResponse('Forbidden'),
            '422': errorResponse('Invalid query parameters'),
            '429': errorResponse('Rate limited'),
            '503': errorResponse('Server not ready'),
          },
        },
        post: {
          tags: ['Documents'],
          summary: 'Create a JSON document',
          security: apiKeySecurity,
          parameters: [
            { name: 'collection', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } },
          ],
          responses: {
            '201': {
              description: 'Document created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DocumentEnvelope' },
                },
              },
            },
            '401': errorResponse('Unauthorized'),
            '403': errorResponse('Forbidden'),
            '409': errorResponse('Document ID already exists or write conflict'),
            '422': errorResponse('Validation failed'),
            '429': errorResponse('Rate limited'),
            '503': errorResponse('Server not ready'),
          },
        },
      },
      '/api/v1/collections/{collection}/documents/{id}': {
        get: {
          tags: ['Documents'],
          summary: 'Fetch document by ID',
          security: apiKeySecurity,
          parameters: [
            { name: 'collection', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'bypassCache', in: 'query', schema: { type: 'boolean' } },
            { name: 'If-None-Match', in: 'header', schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description: 'Document payload with ETag',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DocumentEnvelope' },
                },
              },
            },
            '304': { description: 'Not modified' },
            '401': errorResponse('Unauthorized'),
            '403': errorResponse('Forbidden'),
            '404': errorResponse('Document not found'),
            '422': errorResponse('Invalid identifier'),
            '503': errorResponse('Server not ready'),
          },
        },
        patch: {
          tags: ['Documents'],
          summary: 'Partially update document fields with optimistic If-Match',
          security: apiKeySecurity,
          parameters: [
            { name: 'collection', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description: 'Updated document with new ETag',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DocumentEnvelope' },
                },
              },
            },
            '401': errorResponse('Unauthorized'),
            '403': errorResponse('Forbidden'),
            '404': errorResponse('Document not found'),
            '409': errorResponse('Upstream write conflict'),
            '412': errorResponse('Missing or stale If-Match revision'),
            '422': errorResponse('Schema or payload validation failure'),
            '503': errorResponse('Server not ready'),
          },
        },
        put: {
          tags: ['Documents'],
          summary: 'Replace entire document with optimistic If-Match',
          security: apiKeySecurity,
          parameters: [
            { name: 'collection', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description: 'Replaced document with new ETag',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DocumentEnvelope' },
                },
              },
            },
            '401': errorResponse('Unauthorized'),
            '403': errorResponse('Forbidden'),
            '404': errorResponse('Document not found'),
            '409': errorResponse('Upstream write conflict'),
            '412': errorResponse('Missing or stale If-Match revision'),
            '422': errorResponse('Schema or payload validation failure'),
            '503': errorResponse('Server not ready'),
          },
        },
        delete: {
          tags: ['Documents'],
          summary: 'Delete document with optimistic If-Match',
          security: apiKeySecurity,
          parameters: [
            { name: 'collection', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: 'Document deleted' },
            '401': errorResponse('Unauthorized'),
            '403': errorResponse('Forbidden'),
            '404': errorResponse('Document not found'),
            '409': errorResponse('Upstream write conflict'),
            '412': errorResponse('Missing or stale If-Match revision'),
            '503': errorResponse('Server not ready'),
          },
        },
      },
    },
  };
}
