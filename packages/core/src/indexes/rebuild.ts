import {
  DEFAULT_DATABASE_NAME,
  uniqueIndexPrefix,
  validateCollectionName,
  validateDatabaseName,
  type Schema,
} from '@gitdb/schema';
import {
  secondaryLockKey,
  uniqueLockKey,
  type KeyedAsyncLockManager,
} from '../concurrency/doc-locks.js';
import type { BatchDocumentMutation, GitDBEngine } from '../engine.js';
import { NotFoundError, UniqueConstraintError, ValidationError } from '../errors/domain-error.js';
import type { StorageProvider, TreeInspectionProvider } from '../storage/provider.js';
import {
  buildExpectedSecondaryIndexFiles,
  DEFAULT_SECONDARY_BUCKET_PAGE_SIZE,
  gitBlobSha1Hex,
} from './secondary-index.js';
import { deriveUniqueTargetsForDocument, type DerivedUniqueTarget } from './unique-keys.js';

export interface UniqueDuplicateEntry {
  indexName: string;
  fields: string[];
  keyHash: string;
  docIds: string[];
}

export interface DuplicateScanResult {
  database: string;
  collection: string;
  scannedDocuments: number;
  duplicates: UniqueDuplicateEntry[];
  expectedMarkers: Map<string, DerivedUniqueTarget>;
}

export interface IndexRebuildResult {
  database: string;
  collection: string;
  dryRun: boolean;
  rebuilt: boolean;
  scannedDocuments: number;
  validMarkers: number;
  missingMarkers: string[];
  staleMarkers: string[];
  duplicates: UniqueDuplicateEntry[];
  commitSha?: string | undefined;
}

const REBUILD_BATCH_CHUNK_SIZE = 400;

function isTreeInspector(
  provider: StorageProvider
): provider is StorageProvider & TreeInspectionProvider {
  return typeof (provider as Partial<TreeInspectionProvider>).getTree === 'function';
}

async function findSubtreeSha(
  inspector: TreeInspectionProvider,
  rootTreeSha: string,
  segments: readonly string[],
  signal?: AbortSignal
): Promise<string | null> {
  let currentSha = rootTreeSha;
  for (const seg of segments) {
    const tree = await inspector.getTree(currentSha, { recursive: false, signal });
    const match = tree.entries.find((e) => e.type === 'tree' && e.path === seg);
    if (!match) {
      return null;
    }
    currentSha = match.sha;
  }
  return currentSha;
}

async function listBlobsRecursive(
  inspector: TreeInspectionProvider,
  treeSha: string,
  prefix: string,
  signal?: AbortSignal
): Promise<Array<{ path: string; sha: string }>> {
  const res = await inspector.getTree(treeSha, { recursive: true, signal });
  if (!res.truncated) {
    return res.entries
      .filter((e) => e.type === 'blob' && e.path.endsWith('.json'))
      .map((e) => ({ path: `${prefix}/${e.path}`, sha: e.sha }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  const nonRec = await inspector.getTree(treeSha, { recursive: false, signal });
  const out: Array<{ path: string; sha: string }> = [];
  for (const entry of nonRec.entries) {
    if (entry.type === 'blob' && entry.path.endsWith('.json')) {
      out.push({ path: `${prefix}/${entry.path}`, sha: entry.sha });
    } else if (entry.type === 'tree') {
      const nested = await listBlobsRecursive(
        inspector,
        entry.sha,
        `${prefix}/${entry.path}`,
        signal
      );
      out.push(...nested);
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

async function collectExistingIndexEntries(
  provider: StorageProvider,
  indexRootPrefix: string,
  signal?: AbortSignal
): Promise<Map<string, string> | null> {
  if (!isTreeInspector(provider)) {
    return null;
  }
  try {
    const head = await provider.getRepositoryHead(signal);
    const segments = indexRootPrefix.split('/').filter(Boolean);
    const subtreeSha = await findSubtreeSha(provider, head.treeSha, segments, signal);
    if (!subtreeSha) {
      return new Map();
    }
    const entries = await listBlobsRecursive(provider, subtreeSha, indexRootPrefix, signal);
    return new Map(entries.map((e) => [e.path, e.sha]));
  } catch (err) {
    if (err instanceof NotFoundError) {
      return null;
    }
    throw err;
  }
}

function parseIndexLockFromPath(
  database: string,
  collection: string,
  indexPath: string
): string | null {
  const prefix = `${uniqueIndexPrefix(database, collection)}/`;
  if (!indexPath.startsWith(prefix)) {
    return null;
  }
  const rel = indexPath.slice(prefix.length);
  const uniqMatch = /^uniq_([a-z0-9_-]{1,64})\/[0-9a-f]{2}\/([0-9a-f]{64})\.json$/.exec(rel);
  if (uniqMatch?.[1] && uniqMatch[2]) {
    return uniqueLockKey(database, collection, uniqMatch[1], uniqMatch[2]);
  }
  const secMatch =
    /^idx_([a-z0-9_-]{1,64})\/[0-9a-f]{2}\/([0-9a-f]{64})(?:\.manifest|_p\d+)\.json$/.exec(rel);
  if (secMatch?.[1] && secMatch[2]) {
    return secondaryLockKey(database, collection, secMatch[1], secMatch[2]);
  }
  return null;
}

async function scanCollectionWithIndexes(
  engine: GitDBEngine,
  options: {
    database: string;
    collection: string;
    schema: Schema;
    collectSecondaryDocs: boolean;
    signal?: AbortSignal | undefined;
  }
): Promise<{
  scannedDocuments: number;
  duplicates: UniqueDuplicateEntry[];
  expectedMarkers: Map<string, DerivedUniqueTarget>;
  docs: Array<{ id: string; updatedAt: string; document: Record<string, unknown> }>;
}> {
  const expectedMarkers = new Map<string, DerivedUniqueTarget>();
  const duplicatesByMarker = new Map<string, UniqueDuplicateEntry>();
  const docs: Array<{ id: string; updatedAt: string; document: Record<string, unknown> }> = [];

  const needsUnique = options.schema.getUniqueIndexes().length > 0;
  const needsSecondary =
    options.collectSecondaryDocs && options.schema.getSecondaryIndexes().length > 0;

  if (!needsUnique && !needsSecondary) {
    return {
      scannedDocuments: 0,
      duplicates: [],
      expectedMarkers,
      docs,
    };
  }

  let cursor: string | undefined;
  let scannedDocuments = 0;

  do {
    const page = await engine.listDocuments(options.collection, {
      database: options.database,
      cursor,
      limit: 100,
      signal: options.signal,
    });

    for (const item of page.items) {
      const env = await engine.getDocument(options.collection, item._id, {
        database: options.database,
        bypassCache: false,
        signal: options.signal,
      });
      if (!env) continue;
      scannedDocuments += 1;

      const updatedAt =
        typeof env.document['updatedAt'] === 'string'
          ? env.document['updatedAt']
          : new Date().toISOString();

      if (needsSecondary) {
        docs.push({ id: item._id, updatedAt, document: env.document });
      }

      if (needsUnique) {
        const targets = deriveUniqueTargetsForDocument(
          options.database,
          options.collection,
          options.schema,
          env.document,
          item._id,
          updatedAt
        );

        for (const target of targets) {
          const existing = expectedMarkers.get(target.markerPath);
          if (!existing) {
            expectedMarkers.set(target.markerPath, target);
            continue;
          }
          if (existing.markerPayload.docId === item._id) {
            continue;
          }
          const dup = duplicatesByMarker.get(target.markerPath);
          if (dup) {
            if (!dup.docIds.includes(item._id)) {
              dup.docIds.push(item._id);
            }
          } else {
            duplicatesByMarker.set(target.markerPath, {
              indexName: target.index.name,
              fields: Object.keys(target.index.fields),
              keyHash: target.keyHash,
              docIds: [existing.markerPayload.docId, item._id],
            });
          }
        }
      }
    }

    cursor = page.nextCursor;
  } while (cursor);

  return {
    scannedDocuments,
    duplicates: [...duplicatesByMarker.values()],
    expectedMarkers,
    docs,
  };
}

/**
 * Scans every persisted document in `(database, collection)` against `schema` unique indexes
 * to detect duplicate values and compute the full expected marker map.
 */
export async function checkUniqueDuplicatesInCollection(
  engine: GitDBEngine,
  options: {
    database?: string | undefined;
    collection: string;
    schema: Schema;
    throwOnDuplicates?: boolean | undefined;
    signal?: AbortSignal | undefined;
  }
): Promise<DuplicateScanResult> {
  const validDb = validateDatabaseName(options.database ?? DEFAULT_DATABASE_NAME);
  const validCollection = validateCollectionName(options.collection);

  const scan = await scanCollectionWithIndexes(engine, {
    database: validDb,
    collection: validCollection,
    schema: options.schema,
    collectSecondaryDocs: false,
    signal: options.signal,
  });

  if (options.throwOnDuplicates && scan.duplicates.length > 0) {
    const firstDup = scan.duplicates[0]!;
    throw new UniqueConstraintError(
      `Duplicate values detected in "${validCollection}" for unique index "${firstDup.indexName}" (${firstDup.fields.join(', ')}).`,
      {
        collection: validCollection,
        database: validDb,
        indexName: firstDup.indexName,
        fields: firstDup.fields,
        existingId: firstDup.docIds[0],
      }
    );
  }

  return {
    database: validDb,
    collection: validCollection,
    scannedDocuments: scan.scannedDocuments,
    duplicates: scan.duplicates,
    expectedMarkers: scan.expectedMarkers,
  };
}

/**
 * Verifies or repairs unique marker AND secondary bucket index consistency for `(database, collection)`.
 * When `dryRun` is false and missing/stale index files exist, writes atomic repair commits;
 * refuses rebuild with `UniqueConstraintError` (409) when duplicate values exist.
 */
export async function rebuildCollectionUniqueIndexes(
  engine: GitDBEngine,
  provider: StorageProvider,
  options: {
    database?: string | undefined;
    collection: string;
    schema?: Schema | undefined;
    locks?: KeyedAsyncLockManager | undefined;
    dryRun?: boolean | undefined;
    secondaryPageSize?: number | undefined;
    signal?: AbortSignal | undefined;
  }
): Promise<IndexRebuildResult> {
  const validDb = validateDatabaseName(options.database ?? DEFAULT_DATABASE_NAME);
  const validCollection = validateCollectionName(options.collection);
  const dryRun = Boolean(options.dryRun);
  const schema = options.schema ?? engine.getSchema(validCollection, validDb);

  if (!schema) {
    throw new ValidationError(
      `Collection "${validCollection}" in database "${validDb}" has no registered schema.`
    );
  }

  const scan = await scanCollectionWithIndexes(engine, {
    database: validDb,
    collection: validCollection,
    schema,
    collectSecondaryDocs: true,
    signal: options.signal,
  });

  const expectedSecondaryFiles =
    schema.getSecondaryIndexes().length > 0
      ? buildExpectedSecondaryIndexFiles(
          validDb,
          validCollection,
          schema,
          scan.docs,
          options.secondaryPageSize ?? DEFAULT_SECONDARY_BUCKET_PAGE_SIZE
        )
      : new Map<string, string>();

  const indexRootPrefix = uniqueIndexPrefix(validDb, validCollection);
  const existingEntries = await collectExistingIndexEntries(
    provider,
    indexRootPrefix,
    options.signal
  );

  const missingMarkers: string[] = [];
  let validMarkers = 0;

  if (existingEntries !== null) {
    for (const markerPath of scan.expectedMarkers.keys()) {
      if (existingEntries.has(markerPath)) {
        validMarkers += 1;
      } else {
        missingMarkers.push(markerPath);
      }
    }
    for (const [secPath, secContent] of expectedSecondaryFiles.entries()) {
      const existingSha = existingEntries.get(secPath);
      if (existingSha === gitBlobSha1Hex(secContent)) {
        validMarkers += 1;
      } else {
        missingMarkers.push(secPath);
      }
    }
  } else {
    for (const markerPath of scan.expectedMarkers.keys()) {
      const existing = await provider.getDocument(markerPath, options.signal);
      if (existing) {
        validMarkers += 1;
      } else {
        missingMarkers.push(markerPath);
      }
    }
    for (const [secPath, secContent] of expectedSecondaryFiles.entries()) {
      const existing = await provider.getDocument(secPath, options.signal);
      if (existing && gitBlobSha1Hex(secContent) === existing.revision) {
        validMarkers += 1;
      } else {
        missingMarkers.push(secPath);
      }
    }
  }

  const staleMarkers: string[] = [];
  if (existingEntries !== null) {
    for (const existingPath of existingEntries.keys()) {
      if (!scan.expectedMarkers.has(existingPath) && !expectedSecondaryFiles.has(existingPath)) {
        staleMarkers.push(existingPath);
      }
    }
  }

  missingMarkers.sort();
  staleMarkers.sort();

  if (dryRun) {
    return {
      database: validDb,
      collection: validCollection,
      dryRun: true,
      rebuilt: false,
      scannedDocuments: scan.scannedDocuments,
      validMarkers,
      missingMarkers,
      staleMarkers,
      duplicates: scan.duplicates,
    };
  }

  if (scan.duplicates.length > 0) {
    const firstDup = scan.duplicates[0]!;
    throw new UniqueConstraintError(
      `Cannot rebuild indexes on "${validCollection}" because duplicate values exist for unique index "${firstDup.indexName}" (${firstDup.fields.join(', ')}).`,
      {
        collection: validCollection,
        database: validDb,
        indexName: firstDup.indexName,
        fields: firstDup.fields,
        existingId: firstDup.docIds[0],
      }
    );
  }

  if (missingMarkers.length === 0 && staleMarkers.length === 0) {
    return {
      database: validDb,
      collection: validCollection,
      dryRun: false,
      rebuilt: false,
      scannedDocuments: scan.scannedDocuments,
      validMarkers,
      missingMarkers: [],
      staleMarkers: [],
      duplicates: [],
    };
  }

  const mutations: BatchDocumentMutation[] = [];
  const lockKeys: string[] = [];

  for (const path of missingMarkers) {
    const uniqTarget = scan.expectedMarkers.get(path);
    if (uniqTarget) {
      lockKeys.push(uniqTarget.lockKey);
      mutations.push({
        cacheDocument: false,
        operation: {
          kind: 'put',
          path: uniqTarget.markerPath,
          content: { ...uniqTarget.markerPayload },
          precondition: { kind: 'any' },
        },
      });
      continue;
    }

    const secContent = expectedSecondaryFiles.get(path);
    if (secContent !== undefined) {
      const maybeLock = parseIndexLockFromPath(validDb, validCollection, path);
      if (maybeLock) {
        lockKeys.push(maybeLock);
      }
      mutations.push({
        cacheDocument: false,
        operation: {
          kind: 'put',
          path,
          content: secContent,
          precondition: { kind: 'any' },
        },
      });
    }
  }

  for (const stalePath of staleMarkers) {
    const maybeLock = parseIndexLockFromPath(validDb, validCollection, stalePath);
    if (maybeLock) {
      lockKeys.push(maybeLock);
    }
    mutations.push({
      cacheDocument: false,
      operation: {
        kind: 'delete',
        path: stalePath,
        allowMissing: true,
      },
    });
  }

  const targetPrefix =
    validDb === DEFAULT_DATABASE_NAME ? validCollection : `${validDb}/${validCollection}`;

  const runCommitChunks = async (): Promise<string | undefined> => {
    let lastCommitSha: string | undefined;
    for (let i = 0; i < mutations.length; i += REBUILD_BATCH_CHUNK_SIZE) {
      const chunk = mutations.slice(i, i + REBUILD_BATCH_CHUNK_SIZE);
      const res = await engine.executeBatchDocuments(chunk, {
        commitMessage: `gitdb: rebuild indexes ${targetPrefix}`,
        signal: options.signal,
      });
      lastCommitSha = res.commitSha;
    }
    return lastCommitSha;
  };

  const commitSha = options.locks
    ? await options.locks.withLocks(lockKeys, runCommitChunks)
    : await runCommitChunks();

  return {
    database: validDb,
    collection: validCollection,
    dryRun: false,
    rebuilt: true,
    scannedDocuments: scan.scannedDocuments,
    validMarkers,
    missingMarkers,
    staleMarkers,
    duplicates: [],
    ...(commitSha !== undefined ? { commitSha } : {}),
  };
}

export const rebuildCollectionIndexes = rebuildCollectionUniqueIndexes;
