import { createHash } from 'node:crypto';
import {
  secondaryIndexManifestPath,
  secondaryIndexPagePath,
  type NormalizedIndexDefinition,
  type Schema,
} from '@gitdb/schema';
import { secondaryLockKey } from '../concurrency/doc-locks.js';
import type { CommitBatchOperation, StorageProvider } from '../storage/provider.js';
import { canonicalIndexKey } from './unique-keys.js';

export const DEFAULT_SECONDARY_BUCKET_PAGE_SIZE = 500;

export interface SecondaryIndexEntry {
  _id: string;
  updatedAt: string;
}

export interface SecondaryBucketManifest {
  version: 1;
  indexName: string;
  keyHash: string;
  totalCount: number;
  pageSize: number;
  pages: number[];
  pageCounts: Record<string, number>;
}

export interface SecondaryBucketPage {
  version: 1;
  indexName: string;
  keyHash: string;
  page: number;
  entries: SecondaryIndexEntry[];
}

export interface DerivedSecondaryTarget {
  database: string;
  collection: string;
  index: NormalizedIndexDefinition;
  keyHash: string;
  manifestPath: string;
  lockKey: string;
  entry: SecondaryIndexEntry;
}

export interface SecondaryLookupResult {
  items: SecondaryIndexEntry[];
  totalCount: number;
  nextCursor?: string | undefined;
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      offset?: unknown;
    };
    return typeof parsed.offset === 'number' &&
      Number.isInteger(parsed.offset) &&
      parsed.offset >= 0
      ? parsed.offset
      : 0;
  } catch {
    return 0;
  }
}

export function gitBlobSha1Hex(serializedText: string): string {
  const bytes = Buffer.from(serializedText, 'utf8');
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

/**
 * Matches a lookup filter key set against a schema's declared unique or secondary indexes.
 */
export function matchSchemaIndex(
  schema: Schema,
  filter: Record<string, unknown>,
  uniqueOnly: boolean
): NormalizedIndexDefinition | null {
  const filterKeys = Object.keys(filter)
    .filter((k) => !k.startsWith('$'))
    .sort();
  if (filterKeys.length === 0) return null;

  const candidates = uniqueOnly
    ? schema.getUniqueIndexes()
    : [...schema.getUniqueIndexes(), ...schema.getSecondaryIndexes()];

  for (const idx of candidates) {
    const idxKeys = Object.keys(idx.fields).sort();
    if (idxKeys.length === filterKeys.length && idxKeys.every((k, i) => k === filterKeys[i])) {
      return idx;
    }
  }
  return null;
}

/**
 * Computes all sharded non-unique secondary index targets for a document.
 */
export function deriveSecondaryTargetsForDocument(
  database: string,
  collection: string,
  schema: Schema | undefined,
  doc: Record<string, unknown>,
  docId: string,
  updatedAt: string
): DerivedSecondaryTarget[] {
  if (!schema) return [];
  const secIndexes = schema.getSecondaryIndexes();
  if (secIndexes.length === 0) return [];

  const targets: DerivedSecondaryTarget[] = [];
  for (const index of secIndexes) {
    const computed = canonicalIndexKey(doc, index);
    if (!computed) continue;
    targets.push({
      database,
      collection,
      index,
      keyHash: computed.keyHash,
      manifestPath: secondaryIndexManifestPath(database, collection, index.name, computed.keyHash),
      lockKey: secondaryLockKey(database, collection, index.name, computed.keyHash),
      entry: {
        _id: docId,
        updatedAt,
      },
    });
  }
  return targets;
}

interface BucketMutationGroup {
  database: string;
  collection: string;
  indexName: string;
  keyHash: string;
  manifestPath: string;
  additions: SecondaryIndexEntry[];
  removals: SecondaryIndexEntry[];
}

function parseManifest(
  raw: Record<string, unknown> | undefined,
  indexName: string,
  keyHash: string,
  defaultPageSize: number
): SecondaryBucketManifest {
  if (!raw) {
    return {
      version: 1,
      indexName,
      keyHash,
      totalCount: 0,
      pageSize: defaultPageSize,
      pages: [],
      pageCounts: {},
    };
  }
  const pages = Array.isArray(raw['pages'])
    ? (raw['pages'] as unknown[])
        .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1)
        .sort((a, b) => a - b)
    : [];
  const pageCounts: Record<string, number> = {};
  if (raw['pageCounts'] && typeof raw['pageCounts'] === 'object') {
    for (const [k, v] of Object.entries(raw['pageCounts'] as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0) {
        pageCounts[k] = v;
      }
    }
  }
  const pageSize =
    typeof raw['pageSize'] === 'number' && Number.isInteger(raw['pageSize']) && raw['pageSize'] >= 1
      ? raw['pageSize']
      : defaultPageSize;
  return {
    version: 1,
    indexName,
    keyHash,
    totalCount: typeof raw['totalCount'] === 'number' ? raw['totalCount'] : 0,
    pageSize,
    pages,
    pageCounts,
  };
}

function parsePage(
  raw: Record<string, unknown> | undefined,
  indexName: string,
  keyHash: string,
  page: number
): SecondaryBucketPage {
  if (!raw || !Array.isArray(raw['entries'])) {
    return {
      version: 1,
      indexName,
      keyHash,
      page,
      entries: [],
    };
  }
  const entries: SecondaryIndexEntry[] = [];
  for (const item of raw['entries'] as unknown[]) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as Record<string, unknown>)['_id'] === 'string'
    ) {
      entries.push({
        _id: (item as Record<string, unknown>)['_id'] as string,
        updatedAt:
          typeof (item as Record<string, unknown>)['updatedAt'] === 'string'
            ? ((item as Record<string, unknown>)['updatedAt'] as string)
            : '',
      });
    }
  }
  return {
    version: 1,
    indexName,
    keyHash,
    page,
    entries,
  };
}

/**
 * Computes atomic batch operations to add/remove secondary index bucket entries without
 * rewriting unaffected pages. Caller MUST hold `secLockKey` locks for all targets.
 */
export async function stageSecondaryIndexMutations(
  provider: StorageProvider,
  options: {
    additions: readonly DerivedSecondaryTarget[];
    removals: readonly DerivedSecondaryTarget[];
    pageSize?: number | undefined;
    signal?: AbortSignal | undefined;
  }
): Promise<CommitBatchOperation[]> {
  const defaultPageSize = Math.max(1, options.pageSize ?? DEFAULT_SECONDARY_BUCKET_PAGE_SIZE);
  const groups = new Map<string, BucketMutationGroup>();

  const ensureGroup = (t: DerivedSecondaryTarget): BucketMutationGroup => {
    let g = groups.get(t.manifestPath);
    if (!g) {
      g = {
        database: t.database,
        collection: t.collection,
        indexName: t.index.name,
        keyHash: t.keyHash,
        manifestPath: t.manifestPath,
        additions: [],
        removals: [],
      };
      groups.set(t.manifestPath, g);
    }
    return g;
  };

  for (const rem of options.removals) {
    ensureGroup(rem).removals.push(rem.entry);
  }
  for (const add of options.additions) {
    ensureGroup(add).additions.push(add.entry);
  }

  const operations: CommitBatchOperation[] = [];

  for (const group of groups.values()) {
    const existingManifestDoc = await provider.getDocument(group.manifestPath, options.signal);
    const manifestRev = existingManifestDoc?.revision ?? null;
    const manifest = parseManifest(
      existingManifestDoc?.value,
      group.indexName,
      group.keyHash,
      defaultPageSize
    );
    const effectivePageSize = manifest.pageSize;

    const loadedPages = new Map<
      number,
      { revision: string | null; data: SecondaryBucketPage; dirty: boolean }
    >();

    const loadPage = async (pageNum: number) => {
      let cached = loadedPages.get(pageNum);
      if (cached) return cached;
      const pPath = secondaryIndexPagePath(
        group.database,
        group.collection,
        group.indexName,
        group.keyHash,
        pageNum
      );
      const doc = manifest.pages.includes(pageNum)
        ? await provider.getDocument(pPath, options.signal)
        : null;
      cached = {
        revision: doc?.revision ?? null,
        data: parsePage(doc?.value, group.indexName, group.keyHash, pageNum),
        dirty: false,
      };
      loadedPages.set(pageNum, cached);
      return cached;
    };

    const deletedPages = new Set<number>();

    // Process removals first
    if (existingManifestDoc && group.removals.length > 0) {
      const remIds = new Set(group.removals.map((r) => r._id));
      const pagesSnapshot = [...manifest.pages];
      for (const pageNum of pagesSnapshot) {
        if (remIds.size === 0) break;
        const pageState = await loadPage(pageNum);
        const beforeLen = pageState.data.entries.length;
        const filtered = pageState.data.entries.filter((e) => !remIds.has(e._id));
        if (filtered.length !== beforeLen) {
          for (const e of pageState.data.entries) {
            if (remIds.has(e._id)) {
              remIds.delete(e._id);
            }
          }
          pageState.data.entries = filtered;
          pageState.dirty = true;
          if (filtered.length === 0) {
            manifest.pages = manifest.pages.filter((p) => p !== pageNum);
            delete manifest.pageCounts[String(pageNum)];
            deletedPages.add(pageNum);
          } else {
            manifest.pageCounts[String(pageNum)] = filtered.length;
          }
        }
      }
    }

    // Process additions
    for (const addEntry of group.additions) {
      // Find first active page with capacity below effectivePageSize
      let targetPageNum = manifest.pages.find(
        (p) => (manifest.pageCounts[String(p)] ?? 0) < effectivePageSize
      );
      if (targetPageNum === undefined) {
        const maxPage = manifest.pages.length > 0 ? manifest.pages[manifest.pages.length - 1]! : 0;
        targetPageNum = maxPage + 1;
        manifest.pages.push(targetPageNum);
        manifest.pages.sort((a, b) => a - b);
        deletedPages.delete(targetPageNum);
      }

      const pageState = await loadPage(targetPageNum);
      const existingIdx = pageState.data.entries.findIndex((e) => e._id === addEntry._id);
      if (existingIdx >= 0) {
        pageState.data.entries[existingIdx] = addEntry;
      } else {
        pageState.data.entries.push(addEntry);
        pageState.data.entries.sort((a, b) => a._id.localeCompare(b._id));
      }
      pageState.dirty = true;
      manifest.pageCounts[String(targetPageNum)] = pageState.data.entries.length;
    }

    // Recompute totalCount from pageCounts
    let total = 0;
    for (const p of manifest.pages) {
      total += manifest.pageCounts[String(p)] ?? 0;
    }
    manifest.totalCount = total;

    // Emit page operations
    for (const delPage of deletedPages) {
      const pPath = secondaryIndexPagePath(
        group.database,
        group.collection,
        group.indexName,
        group.keyHash,
        delPage
      );
      operations.push({
        kind: 'delete',
        path: pPath,
        allowMissing: true,
      });
    }

    for (const [pageNum, pageState] of loadedPages.entries()) {
      if (!pageState.dirty || deletedPages.has(pageNum)) continue;
      const pPath = secondaryIndexPagePath(
        group.database,
        group.collection,
        group.indexName,
        group.keyHash,
        pageNum
      );
      operations.push({
        kind: 'put',
        path: pPath,
        content: JSON.stringify(pageState.data, null, 2) + '\n',
        precondition: pageState.revision
          ? { kind: 'revision', revision: pageState.revision }
          : { kind: 'absent' },
      });
    }

    // Emit manifest operation
    if (manifest.pages.length === 0) {
      if (manifestRev !== null) {
        operations.push({
          kind: 'delete',
          path: group.manifestPath,
          allowMissing: true,
        });
      }
    } else {
      operations.push({
        kind: 'put',
        path: group.manifestPath,
        content: JSON.stringify(manifest, null, 2) + '\n',
        precondition: manifestRev
          ? { kind: 'revision', revision: manifestRev }
          : { kind: 'absent' },
      });
    }
  }

  return operations;
}

/**
 * Resolves bounded paginated ID entries directly from a secondary bucket's manifest + pages.
 */
export async function querySecondaryBucket(
  provider: StorageProvider,
  options: {
    database: string;
    collection: string;
    indexName: string;
    keyHash: string;
    cursor?: string | undefined;
    limit?: number | undefined;
    signal?: AbortSignal | undefined;
  }
): Promise<SecondaryLookupResult> {
  const manifestPath = secondaryIndexManifestPath(
    options.database,
    options.collection,
    options.indexName,
    options.keyHash
  );
  const manifestDoc = await provider.getDocument(manifestPath, options.signal);
  if (!manifestDoc) {
    return { items: [], totalCount: 0 };
  }

  const manifest = parseManifest(
    manifestDoc.value,
    options.indexName,
    options.keyHash,
    DEFAULT_SECONDARY_BUCKET_PAGE_SIZE
  );
  const offset = decodeCursor(options.cursor);
  const limit = Math.max(1, Math.min(options.limit ?? 20, 100));

  if (offset >= manifest.totalCount || manifest.pages.length === 0) {
    return { items: [], totalCount: manifest.totalCount };
  }

  const collected: SecondaryIndexEntry[] = [];
  let cumulative = 0;

  for (const pageNum of manifest.pages) {
    const estimatedCount = manifest.pageCounts[String(pageNum)] ?? manifest.pageSize;
    if (cumulative + estimatedCount <= offset) {
      cumulative += estimatedCount;
      continue;
    }

    const pPath = secondaryIndexPagePath(
      options.database,
      options.collection,
      options.indexName,
      options.keyHash,
      pageNum
    );
    const pageDoc = await provider.getDocument(pPath, options.signal);
    const parsedPage = parsePage(pageDoc?.value, options.indexName, options.keyHash, pageNum);
    const pageEntries = parsedPage.entries;

    if (cumulative + pageEntries.length <= offset) {
      cumulative += pageEntries.length;
      continue;
    }

    const startInPage = Math.max(0, offset - cumulative);
    for (let i = startInPage; i < pageEntries.length && collected.length < limit; i++) {
      collected.push(pageEntries[i]!);
    }
    cumulative += pageEntries.length;
    if (collected.length >= limit) {
      break;
    }
  }

  const nextOffset = offset + collected.length;
  return {
    items: collected,
    totalCount: manifest.totalCount,
    ...(nextOffset < manifest.totalCount ? { nextCursor: encodeCursor(nextOffset) } : {}),
  };
}

/**
 * Generates expected secondary index manifests and bucket pages from scanned collection documents
 * for deterministic index rebuilds.
 */
export function buildExpectedSecondaryIndexFiles(
  database: string,
  collection: string,
  schema: Schema,
  docs: ReadonlyArray<{ id: string; updatedAt: string; document: Record<string, unknown> }>,
  pageSize = DEFAULT_SECONDARY_BUCKET_PAGE_SIZE
): Map<string, string> {
  const expectedFiles = new Map<string, string>();
  const grouped = new Map<
    string,
    { indexName: string; keyHash: string; entries: SecondaryIndexEntry[] }
  >();

  for (const docItem of docs) {
    const targets = deriveSecondaryTargetsForDocument(
      database,
      collection,
      schema,
      docItem.document,
      docItem.id,
      docItem.updatedAt
    );
    for (const target of targets) {
      const k = `${target.index.name}:${target.keyHash}`;
      let bucket = grouped.get(k);
      if (!bucket) {
        bucket = { indexName: target.index.name, keyHash: target.keyHash, entries: [] };
        grouped.set(k, bucket);
      }
      bucket.entries.push(target.entry);
    }
  }

  const boundedSize = Math.max(1, pageSize);
  for (const bucket of grouped.values()) {
    bucket.entries.sort((a, b) => a._id.localeCompare(b._id));
    const pages: number[] = [];
    const pageCounts: Record<string, number> = {};
    let pageNum = 1;

    for (let i = 0; i < bucket.entries.length; i += boundedSize) {
      const chunk = bucket.entries.slice(i, i + boundedSize);
      pages.push(pageNum);
      pageCounts[String(pageNum)] = chunk.length;
      const pagePath = secondaryIndexPagePath(
        database,
        collection,
        bucket.indexName,
        bucket.keyHash,
        pageNum
      );
      const pageObj: SecondaryBucketPage = {
        version: 1,
        indexName: bucket.indexName,
        keyHash: bucket.keyHash,
        page: pageNum,
        entries: chunk,
      };
      expectedFiles.set(pagePath, JSON.stringify(pageObj, null, 2) + '\n');
      pageNum += 1;
    }

    const manifestPath = secondaryIndexManifestPath(
      database,
      collection,
      bucket.indexName,
      bucket.keyHash
    );
    const manifestObj: SecondaryBucketManifest = {
      version: 1,
      indexName: bucket.indexName,
      keyHash: bucket.keyHash,
      totalCount: bucket.entries.length,
      pageSize: boundedSize,
      pages,
      pageCounts,
    };
    expectedFiles.set(manifestPath, JSON.stringify(manifestObj, null, 2) + '\n');
  }

  return expectedFiles;
}
