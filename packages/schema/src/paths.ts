import { SchemaValidationError } from './errors.js';
import { assertValidObjectId, isValidObjectId } from './object-id.js';
import { sha256Hex } from './sha256.js';

/** Strict collection name allowlist: lowercase alphanumeric with `-` or `_`, max 64 chars. */
export const COLLECTION_NAME_REGEX = /^[a-z][a-z0-9_-]{0,63}$/;

/** Collection names disallowed even if syntactically valid to avoid control-plane collisions. */
export const RESERVED_COLLECTION_NAMES = new Set(['collections', 'admin', 'health', 'gitdb']);

/** Strict database name allowlist matching MongoDB-safe URL/filesystem path boundaries. */
export const DATABASE_NAME_REGEX = /^[a-z][a-z0-9_-]{0,63}$/;

/** Reserved logical database names avoiding collisions with admin/control-plane routes. */
export const RESERVED_DATABASE_NAMES = new Set([
  'admin',
  'local',
  'config',
  'gitdb',
  'health',
  'databases',
]);

/** Supported repository sharding layouts for JSON document paths. */
export type DocumentLayout = 'sha256-prefix-1x2' | 'sha256-prefix-2x2';

export const DEFAULT_DATABASE_NAME = 'default';
export const DEFAULT_DATABASES_ROOT = 'databases';
export const DEFAULT_COLLECTIONS_ROOT = 'collections';

export interface DatabasePathOptions {
  databasesRoot?: string | undefined;
  collectionsRoot?: string | undefined;
  legacyRoot?: boolean | undefined;
}

/**
 * Validates a logical database name against the strict allowlist and reserved names.
 */
export function validateDatabaseName(name: unknown): string {
  if (
    typeof name !== 'string' ||
    !DATABASE_NAME_REGEX.test(name) ||
    RESERVED_DATABASE_NAMES.has(name)
  ) {
    throw new SchemaValidationError('Invalid database name.', [
      {
        path: 'database',
        code: 'invalid_database_name',
        message:
          'Database name must match /^[a-z][a-z0-9_-]{0,63}$/ and must not use reserved names.',
      },
    ]);
  }
  return name;
}

/**
 * Validates a collection name against the allowlist and reserved names.
 */
export function validateCollectionName(name: unknown): string {
  if (
    typeof name !== 'string' ||
    !COLLECTION_NAME_REGEX.test(name) ||
    RESERVED_COLLECTION_NAMES.has(name)
  ) {
    throw new SchemaValidationError('Invalid collection name.', [
      {
        path: 'collection',
        code: 'invalid_collection_name',
        message:
          'Collection name must match /^[a-z][a-z0-9_-]{0,63}$/ and must not use reserved names.',
      },
    ]);
  }
  return name;
}

/**
 * Validates a repository `collectionsRoot` relative folder path without traversal characters.
 */
export function validateCollectionsRoot(collectionsRoot: string): string {
  const trimmed = collectionsRoot.replace(/^\/+|\/+$/g, '');
  if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(trimmed)) {
    throw new SchemaValidationError('Invalid collectionsRoot path.', [
      {
        path: 'collectionsRoot',
        code: 'invalid_collections_root',
        message: 'collectionsRoot must be a safe relative path without traversal segments.',
      },
    ]);
  }
  return trimmed;
}

/**
 * Returns the repository directory prefix for a collection (e.g. `collections/users`).
 */
export function collectionPrefix(
  collection: string,
  collectionsRoot = DEFAULT_COLLECTIONS_ROOT
): string {
  const validCollection = validateCollectionName(collection);
  const validRoot = validateCollectionsRoot(collectionsRoot);
  return `${validRoot}/${validCollection}`;
}

/**
 * Derives the deterministic repository path for a document ID using SHA-256 prefix sharding.
 */
export function documentPath(
  collection: string,
  id: string,
  layout: DocumentLayout = 'sha256-prefix-1x2',
  collectionsRoot = DEFAULT_COLLECTIONS_ROOT
): string {
  const prefix = collectionPrefix(collection, collectionsRoot);
  const validId = assertValidObjectId(id, 'id');
  const hash = sha256Hex(validId);

  if (layout === 'sha256-prefix-2x2') {
    return `${prefix}/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${validId}.json`;
  }
  return `${prefix}/${hash.slice(0, 2)}/${validId}.json`;
}

/**
 * Parses and verifies a repository document path against the active layout and hash prefix.
 */
export function parseDocumentPath(
  repoPath: string,
  layout: DocumentLayout = 'sha256-prefix-1x2',
  collectionsRoot = DEFAULT_COLLECTIONS_ROOT
): { collection: string; id: string } | null {
  const validRoot = validateCollectionsRoot(collectionsRoot);
  const rootPrefix = `${validRoot}/`;
  if (!repoPath.startsWith(rootPrefix)) {
    return null;
  }

  const parts = repoPath.slice(rootPrefix.length).split('/');
  const expectedSegments = layout === 'sha256-prefix-2x2' ? 4 : 3;
  if (parts.length !== expectedSegments) {
    return null;
  }

  const collection = parts[0];
  const fileName = parts[parts.length - 1];
  if (!collection || !fileName || !fileName.endsWith('.json')) {
    return null;
  }

  try {
    validateCollectionName(collection);
  } catch {
    return null;
  }

  const id = fileName.slice(0, -5);
  if (!isValidObjectId(id)) {
    return null;
  }

  // Confirm bucket prefix actually matches the SHA-256 derivation for this ID.
  const expected = documentPath(collection, id, layout, validRoot);
  return expected === repoPath ? { collection, id } : null;
}

/**
 * Resolves the repository directory root containing collections for a logical database.
 */
export function databaseCollectionsRoot(
  database: string,
  options: DatabasePathOptions = {}
): string {
  const validDb = validateDatabaseName(database);
  const validColRoot = validateCollectionsRoot(options.collectionsRoot ?? DEFAULT_COLLECTIONS_ROOT);
  if (options.legacyRoot && validDb === DEFAULT_DATABASE_NAME) {
    return validColRoot;
  }
  const validDbRoot = validateCollectionsRoot(options.databasesRoot ?? DEFAULT_DATABASES_ROOT);
  return `${validDbRoot}/${validDb}/${validColRoot}`;
}

/**
 * Returns the repository directory prefix for `(database, collection)`.
 */
export function databaseCollectionPrefix(
  database: string,
  collection: string,
  options: DatabasePathOptions = {}
): string {
  return collectionPrefix(collection, databaseCollectionsRoot(database, options));
}

/**
 * Derives the deterministic repository path for `(database, collection, id)` using SHA-256 sharding.
 */
export function databaseDocumentPath(
  database: string,
  collection: string,
  id: string,
  layout: DocumentLayout = 'sha256-prefix-1x2',
  options: DatabasePathOptions = {}
): string {
  return documentPath(collection, id, layout, databaseCollectionsRoot(database, options));
}

/**
 * Parses and verifies a database-scoped repository path (and optional `'default'` legacy root path).
 */
export function parseDatabaseDocumentPath(
  repoPath: string,
  layout: DocumentLayout = 'sha256-prefix-1x2',
  options: {
    databasesRoot?: string | undefined;
    collectionsRoot?: string | undefined;
    allowLegacyDefaultRoot?: boolean | undefined;
  } = {}
): { database: string; collection: string; id: string } | null {
  const validDbRoot = validateCollectionsRoot(options.databasesRoot ?? DEFAULT_DATABASES_ROOT);
  const dbRootPrefix = `${validDbRoot}/`;

  if (repoPath.startsWith(dbRootPrefix)) {
    const remainder = repoPath.slice(dbRootPrefix.length);
    const firstSlash = remainder.indexOf('/');
    if (firstSlash <= 0) {
      return null;
    }
    const candidateDb = remainder.slice(0, firstSlash);
    try {
      validateDatabaseName(candidateDb);
    } catch {
      return null;
    }
    const parsed = parseDocumentPath(
      repoPath,
      layout,
      databaseCollectionsRoot(candidateDb, {
        databasesRoot: validDbRoot,
        collectionsRoot: options.collectionsRoot,
        legacyRoot: false,
      })
    );
    return parsed ? { database: candidateDb, ...parsed } : null;
  }

  if (options.allowLegacyDefaultRoot !== false) {
    const legacyParsed = parseDocumentPath(
      repoPath,
      layout,
      options.collectionsRoot ?? DEFAULT_COLLECTIONS_ROOT
    );
    if (legacyParsed) {
      return { database: DEFAULT_DATABASE_NAME, ...legacyParsed };
    }
  }

  return null;
}

export const INDEX_NAME_REGEX = /^[a-z0-9_-]{1,64}$/;
export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

/**
 * Validates an index name against safe filesystem and URL allowlists.
 */
export function validateIndexName(indexName: unknown): string {
  if (typeof indexName !== 'string' || !INDEX_NAME_REGEX.test(indexName)) {
    throw new SchemaValidationError(
      'Invalid index name. Use 1-64 lowercase alphanumeric, underscore, or hyphen characters.',
      [
        {
          path: 'indexName',
          code: 'invalid_index_name',
          message: 'Index name must match /^[a-z0-9_-]{1,64}$/.',
        },
      ]
    );
  }
  return indexName;
}

/**
 * Returns the repository directory prefix for unique/secondary indexes of `(database, collection)`.
 */
export function uniqueIndexPrefix(
  database: string,
  collection: string,
  indexName?: string
): string {
  const validDb = validateDatabaseName(database);
  const validCollection = validateCollectionName(collection);
  const base = `.gitdb/${DEFAULT_DATABASES_ROOT}/${validDb}/indexes/${validCollection}`;
  if (indexName === undefined) {
    return base;
  }
  return `${base}/uniq_${validateIndexName(indexName)}`;
}

/**
 * Derives the deterministic SHA-256 sharded marker path for a unique index tuple hash.
 */
export function uniqueIndexMarkerPath(
  database: string,
  collection: string,
  indexName: string,
  keyHash: string
): string {
  if (!SHA256_HEX_REGEX.test(keyHash)) {
    throw new SchemaValidationError(`Invalid SHA-256 key hash "${keyHash}" for unique index.`);
  }
  return `${uniqueIndexPrefix(database, collection, indexName)}/${keyHash.slice(0, 2)}/${keyHash}.json`;
}

/**
 * Returns the repository directory prefix for non-unique secondary index buckets of `(database, collection)`.
 */
export function secondaryIndexPrefix(
  database: string,
  collection: string,
  indexName?: string
): string {
  const validDb = validateDatabaseName(database);
  const validCollection = validateCollectionName(collection);
  const base = `.gitdb/${DEFAULT_DATABASES_ROOT}/${validDb}/indexes/${validCollection}`;
  if (indexName === undefined) {
    return base;
  }
  return `${base}/idx_${validateIndexName(indexName)}`;
}

/**
 * Derives the deterministic bucket manifest path for a secondary index value hash.
 */
export function secondaryIndexManifestPath(
  database: string,
  collection: string,
  indexName: string,
  keyHash: string
): string {
  if (!SHA256_HEX_REGEX.test(keyHash)) {
    throw new SchemaValidationError(`Invalid SHA-256 key hash "${keyHash}" for secondary index.`);
  }
  return `${secondaryIndexPrefix(database, collection, indexName)}/${keyHash.slice(0, 2)}/${keyHash}.manifest.json`;
}

/**
 * Derives the deterministic sharded bucket page path for a secondary index value hash (`page >= 1`).
 */
export function secondaryIndexPagePath(
  database: string,
  collection: string,
  indexName: string,
  keyHash: string,
  page: number
): string {
  if (!SHA256_HEX_REGEX.test(keyHash)) {
    throw new SchemaValidationError(`Invalid SHA-256 key hash "${keyHash}" for secondary index.`);
  }
  if (!Number.isInteger(page) || page < 1) {
    throw new SchemaValidationError(
      `Secondary index page must be a positive integer (got ${String(page)}).`
    );
  }
  return `${secondaryIndexPrefix(database, collection, indexName)}/${keyHash.slice(0, 2)}/${keyHash}_p${page}.json`;
}

/**
 * Returns the repository directory prefix for reverse-reference relation shards of a parent collection.
 */
export function reverseRelationPrefix(database: string, targetCollection: string): string {
  const validDb = validateDatabaseName(database);
  const validCollection = validateCollectionName(targetCollection);
  return `.gitdb/${DEFAULT_DATABASES_ROOT}/${validDb}/relations/${validCollection}`;
}

/**
 * Derives the deterministic SHA-256 sharded reverse-reference file path for a referenced parent ID.
 */
export function reverseRelationPath(
  database: string,
  targetCollection: string,
  parentId: string
): string {
  assertValidObjectId(parentId, 'parentId');
  const prefix = reverseRelationPrefix(database, targetCollection);
  const shard = sha256Hex(parentId).slice(0, 2);
  return `${prefix}/${shard}/${parentId}.json`;
}

/**
 * Derives the bounded overflow page path for high-cardinality reverse-reference fan-out on a parent document.
 */
export function reverseRelationOverflowPath(
  database: string,
  targetCollection: string,
  parentId: string,
  sourceKeyHash: string,
  page: number
): string {
  assertValidObjectId(parentId, 'parentId');
  if (!/^[0-9a-f]{12,64}$/.test(sourceKeyHash)) {
    throw new SchemaValidationError(`Invalid reverse-relation source hash "${sourceKeyHash}".`);
  }
  if (!Number.isInteger(page) || page < 1) {
    throw new SchemaValidationError(
      `Reverse-relation overflow page must be a positive integer (got ${String(page)}).`
    );
  }
  const prefix = reverseRelationPrefix(database, targetCollection);
  const shard = sha256Hex(parentId).slice(0, 2);
  return `${prefix}/${shard}/${parentId}_${sourceKeyHash}_p${page}.json`;
}
