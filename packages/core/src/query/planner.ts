import {
  databaseCollectionPrefix,
  isValidObjectId,
  parseDatabaseDocumentPath,
  type DocumentLayout,
  type NormalizedIndexDefinition,
  type Schema,
  type SchemaRelationDefinition,
} from '@gitdb/schema';
import type { DocumentResult } from '../engine.js';
import { QueryScanLimitError, ValidationError } from '../errors/domain-error.js';
import { matchSchemaIndex, querySecondaryBucket } from '../indexes/secondary-index.js';
import { canonicalIndexKey } from '../indexes/unique-keys.js';
import { applyFieldProjection, type FieldProjectionInput } from '../relations/populate.js';
import { loadReverseReferencesForParent, makeSourceKey } from '../relations/reverse-index.js';
import type { StorageProvider } from '../storage/provider.js';
import {
  matchesParsedFilter,
  parseMongoFilter,
  parseSortSpec,
  sortDocumentArray,
  type ParsedFilter,
  type SortFieldSpec,
} from './filter.js';

export type QueryPlanStrategy =
  | { kind: 'id-eq'; id: string }
  | { kind: 'id-in'; ids: string[] }
  | { kind: 'unique'; index: NormalizedIndexDefinition; keyFields: Record<string, unknown> }
  | { kind: 'secondary'; index: NormalizedIndexDefinition; keyFields: Record<string, unknown> }
  | { kind: 'reverse-ref'; relation: SchemaRelationDefinition; parentId: string }
  | { kind: 'bounded-scan' };

export interface QueryPlannerContext {
  provider: StorageProvider;
  getSchema: (collection: string, database: string) => Schema | undefined;
  layout: DocumentLayout;
  collectionsRoot: string;
  legacyRoot: boolean;
  limits: {
    defaultListLimit: number;
    maxListLimit: number;
    maxScanDocs: number;
    maxApiCallsPerQuery: number;
  };
  readDocumentById: (
    database: string,
    collection: string,
    id: string,
    options: {
      bypassCache?: boolean | undefined;
      onUpstreamRead?: () => void;
      signal?: AbortSignal | undefined;
    }
  ) => Promise<DocumentResult | null>;
  findByUniqueKey: (
    collection: string,
    keyFields: Record<string, unknown>,
    options: {
      database: string;
      bypassCache?: boolean | undefined;
      onUpstreamRead?: () => void;
      signal?: AbortSignal | undefined;
    }
  ) => Promise<(DocumentResult & { indexName: string }) | null>;
}

export interface FindQueryOptions {
  database: string;
  collection: string;
  filter?: unknown;
  projection?: FieldProjectionInput | undefined;
  sort?: unknown;
  limit?: number | undefined;
  skip?: number | undefined;
  cursor?: string | undefined;
  bypassCache?: boolean | undefined;
  bypassListLimitCap?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface FindQueryResult {
  database: string;
  collection: string;
  items: DocumentResult[];
  indexed: boolean;
  strategy: QueryPlanStrategy['kind'];
  indexName?: string | undefined;
  scanned: number;
  apiCalls: number;
  nextCursor?: string | undefined;
}

export interface CountQueryResult {
  database: string;
  collection: string;
  count: number;
  indexed: boolean;
  strategy: QueryPlanStrategy['kind'];
  indexName?: string | undefined;
  scanned: number;
  apiCalls: number;
}

function collectTopLevelPredicates(
  parsed: ParsedFilter,
  eqFields: Record<string, unknown>,
  rawIdIn: { found: boolean; values: unknown[] }
): void {
  for (const clause of parsed.clauses) {
    if (clause.kind === 'field') {
      if (clause.hasRawEq) {
        eqFields[clause.path] = clause.rawEqValue;
      } else if (clause.path === '_id' && clause.operators.$in !== undefined && !rawIdIn.found) {
        rawIdIn.found = true;
        rawIdIn.values = [...clause.operators.$in];
      }
    } else if (clause.kind === 'and') {
      for (const sub of clause.clauses) {
        collectTopLevelPredicates(sub, eqFields, rawIdIn);
      }
    }
  }
}

/**
 * Selects the lowest-cost index or bounded-scan strategy for a validated Mongo filter AST.
 */
export function selectQueryPlan(
  parsed: ParsedFilter,
  schema: Schema | undefined
): QueryPlanStrategy {
  const eqFields: Record<string, unknown> = {};
  const idInState: { found: boolean; values: unknown[] } = { found: false, values: [] };
  collectTopLevelPredicates(parsed, eqFields, idInState);

  if (Object.prototype.hasOwnProperty.call(eqFields, '_id')) {
    const rawId = eqFields['_id'];
    if (typeof rawId === 'string' && isValidObjectId(rawId)) {
      return { kind: 'id-eq', id: rawId };
    }
    return { kind: 'id-in', ids: [] };
  }

  if (idInState.found) {
    const validIds = [
      ...new Set(
        idInState.values.filter((v): v is string => typeof v === 'string' && isValidObjectId(v))
      ),
    ];
    return { kind: 'id-in', ids: validIds };
  }

  if (schema && Object.keys(eqFields).length > 0) {
    const uniqueIdx = matchSchemaIndex(schema, eqFields, true);
    if (uniqueIdx) {
      return { kind: 'unique', index: uniqueIdx, keyFields: eqFields };
    }

    const secIdx = matchSchemaIndex(schema, eqFields, false);
    if (secIdx) {
      return { kind: 'secondary', index: secIdx, keyFields: eqFields };
    }

    for (const rel of schema.getRelations()) {
      const candidateVal = eqFields[rel.fieldPath];
      if (typeof candidateVal === 'string' && isValidObjectId(candidateVal)) {
        return { kind: 'reverse-ref', relation: rel, parentId: candidateVal };
      }
    }
  }

  return { kind: 'bounded-scan' };
}

function decodeCursorOffset(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const offset = parsed['offset'];
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
      throw new Error('invalid offset');
    }
    return offset;
  } catch {
    throw new ValidationError('Invalid query cursor.');
  }
}

function encodeCursorOffset(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

/**
 * Executes a bounded `find` or `count` query honoring index acceleration,
 * `maxScanDocs`, `maxApiCallsPerQuery`, server-side sorting, skip/limit, and field projections.
 */
export async function executeQueryPlan(
  ctx: QueryPlannerContext,
  options: FindQueryOptions & { mode: 'find' | 'count' }
): Promise<FindQueryResult | CountQueryResult> {
  const parsedFilter = parseMongoFilter(options.filter);
  const sortSpecs: SortFieldSpec[] = options.mode === 'find' ? parseSortSpec(options.sort) : [];

  const maxLimit = ctx.limits.maxListLimit;
  const defaultLimit = ctx.limits.defaultListLimit;
  const limit =
    options.limit !== undefined
      ? options.bypassListLimitCap
        ? Math.max(1, options.limit)
        : Math.max(1, Math.min(options.limit, maxLimit))
      : defaultLimit;

  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1)) {
    throw new ValidationError('Query "limit" must be a positive integer.');
  }

  const cursorOffset = decodeCursorOffset(options.cursor);
  const rawSkip = options.skip ?? 0;
  if (!Number.isInteger(rawSkip) || rawSkip < 0) {
    throw new ValidationError('Query "skip" must be a non-negative integer.');
  }
  const effectiveSkip = cursorOffset > 0 ? cursorOffset : rawSkip;

  const schema = ctx.getSchema(options.collection, options.database);
  const strategy = selectQueryPlan(parsedFilter, schema);

  const maxScanDocs = Math.max(1, ctx.limits.maxScanDocs);
  const maxApiCalls = Math.max(1, ctx.limits.maxApiCallsPerQuery);
  let scanned = 0;
  let apiCalls = 0;

  const countApiCall = (): void => {
    apiCalls += 1;
    if (apiCalls > maxApiCalls) {
      throw new QueryScanLimitError(
        `Query exceeded maxApiCallsPerQuery (${maxApiCalls}) on "${options.collection}".`,
        {
          database: options.database,
          collection: options.collection,
          scanned,
          maxScanDocs,
          apiCalls,
          maxApiCallsPerQuery: maxApiCalls,
        }
      );
    }
  };

  const checkScanBudget = (moreRemaining: boolean): void => {
    if (scanned >= maxScanDocs && moreRemaining) {
      throw new QueryScanLimitError(
        `Unindexed query scanned ${scanned} documents without completing (maxScanDocs=${maxScanDocs}) on "${options.collection}". Add an index or tighten your filter.`,
        {
          database: options.database,
          collection: options.collection,
          scanned,
          maxScanDocs,
          apiCalls,
          maxApiCallsPerQuery: maxApiCalls,
        }
      );
    }
  };

  const matched: DocumentResult[] = [];
  const needAllMatches = options.mode === 'count' || sortSpecs.length > 0;
  const earlyStopTarget = effectiveSkip + limit + 1;
  let hasMoreResults = false;

  const evaluateCandidateDoc = (doc: DocumentResult | null): void => {
    scanned += 1;
    if (!doc) return;
    if (matchesParsedFilter(doc.document, parsedFilter)) {
      matched.push(doc);
    }
  };

  const fetchBatchIds = async (ids: readonly string[]): Promise<boolean> => {
    for (let i = 0; i < ids.length; i += 6) {
      if (!needAllMatches && matched.length >= earlyStopTarget) {
        hasMoreResults = true;
        return false;
      }
      if (scanned >= maxScanDocs) {
        checkScanBudget(true);
      }
      const allowedSlice = ids.slice(i, Math.min(ids.length, i + 6, i + (maxScanDocs - scanned)));
      const docs = await Promise.all(
        allowedSlice.map((id) =>
          ctx.readDocumentById(options.database, options.collection, id, {
            bypassCache: options.bypassCache,
            onUpstreamRead: countApiCall,
            signal: options.signal,
          })
        )
      );
      for (const doc of docs) {
        evaluateCandidateDoc(doc);
        if (!needAllMatches && matched.length >= earlyStopTarget) {
          hasMoreResults = true;
          return false;
        }
      }
    }
    return true;
  };

  if (strategy.kind === 'id-eq') {
    const doc = await ctx.readDocumentById(options.database, options.collection, strategy.id, {
      bypassCache: options.bypassCache,
      onUpstreamRead: countApiCall,
      signal: options.signal,
    });
    evaluateCandidateDoc(doc);
  } else if (strategy.kind === 'id-in') {
    await fetchBatchIds(strategy.ids);
  } else if (strategy.kind === 'unique') {
    const hit = await ctx.findByUniqueKey(options.collection, strategy.keyFields, {
      database: options.database,
      bypassCache: options.bypassCache,
      onUpstreamRead: countApiCall,
      signal: options.signal,
    });
    evaluateCandidateDoc(hit);
  } else if (strategy.kind === 'secondary') {
    const canonical = canonicalIndexKey(strategy.keyFields, strategy.index);
    if (canonical) {
      let bucketCursor: string | undefined;
      while (true) {
        countApiCall();
        const page = await querySecondaryBucket(ctx.provider, {
          database: options.database,
          collection: options.collection,
          indexName: strategy.index.name,
          keyHash: canonical.keyHash,
          cursor: bucketCursor,
          limit: Math.min(100, Math.max(1, maxScanDocs - scanned)),
          signal: options.signal,
        });
        const keepGoing = await fetchBatchIds(page.items.map((x) => x._id));
        if (!keepGoing || !page.nextCursor) {
          if (page.nextCursor && !hasMoreResults) {
            checkScanBudget(true);
          }
          break;
        }
        checkScanBudget(true);
        bucketCursor = page.nextCursor;
      }
    }
  } else if (strategy.kind === 'reverse-ref') {
    countApiCall();
    const targetDb = strategy.relation.targetDatabase ?? options.database;
    const loaded = await loadReverseReferencesForParent(ctx.provider, {
      database: targetDb,
      collection: strategy.relation.targetCollection,
      parentId: strategy.parentId,
      signal: options.signal,
    });
    const srcKey = makeSourceKey(options.database, options.collection, strategy.relation.fieldPath);
    const childIds = [...(loaded.bySourceKey.get(srcKey) ?? [])].sort();
    await fetchBatchIds(childIds);
  } else {
    // Bounded unindexed scan over collection path tree
    const prefix = databaseCollectionPrefix(options.database, options.collection, {
      collectionsRoot: ctx.collectionsRoot,
      legacyRoot: ctx.legacyRoot,
    });
    let pathCursor: string | undefined;
    while (true) {
      countApiCall();
      const pageLimit = Math.min(100, Math.max(1, maxScanDocs - scanned));
      const res = await ctx.provider.listPaths(prefix, pathCursor, pageLimit, options.signal);
      const ids: string[] = [];
      for (const p of res.paths) {
        const parsed = parseDatabaseDocumentPath(p, ctx.layout, {
          collectionsRoot: ctx.collectionsRoot,
          allowLegacyDefaultRoot: ctx.legacyRoot,
        });
        if (
          parsed &&
          parsed.database === options.database &&
          parsed.collection === options.collection
        ) {
          ids.push(parsed.id);
        }
      }

      const keepGoing = await fetchBatchIds(ids);
      if (!keepGoing) {
        break;
      }
      if (!res.nextCursor) {
        break;
      }
      checkScanBudget(true);
      pathCursor = res.nextCursor;
    }
  }

  const indexName =
    strategy.kind === 'unique' || strategy.kind === 'secondary'
      ? strategy.index.name
      : strategy.kind === 'reverse-ref'
        ? strategy.relation.fieldPath
        : undefined;

  if (options.mode === 'count') {
    return {
      database: options.database,
      collection: options.collection,
      count: matched.length,
      indexed: strategy.kind !== 'bounded-scan',
      strategy: strategy.kind,
      ...(indexName !== undefined ? { indexName } : {}),
      scanned,
      apiCalls,
    };
  }

  const sorted = sortDocumentArray(matched, sortSpecs);
  const sliced = sorted.slice(effectiveSkip, effectiveSkip + limit);
  const moreInSorted = sorted.length > effectiveSkip + sliced.length;
  const nextCursor =
    hasMoreResults || moreInSorted ? encodeCursorOffset(effectiveSkip + sliced.length) : undefined;

  const projectedItems = sliced.map((rec) => ({
    ...rec,
    document:
      options.projection !== undefined
        ? applyFieldProjection(rec.document, options.projection)
        : structuredClone(rec.document),
  }));

  return {
    database: options.database,
    collection: options.collection,
    items: projectedItems,
    indexed: strategy.kind !== 'bounded-scan',
    strategy: strategy.kind,
    ...(indexName !== undefined ? { indexName } : {}),
    scanned,
    apiCalls,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}
