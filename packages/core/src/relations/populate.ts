import { isValidObjectId, type Schema, type SchemaRelationDefinition } from '@gitdb/schema';
import type { DocumentResult } from '../engine.js';
import { NotFoundError, ValidationError } from '../errors/domain-error.js';
import { getFieldValueByDotPath } from './reverse-index.js';

export type FieldProjectionInput = string | readonly string[] | Record<string, 0 | 1 | boolean>;

export interface PopulatePathSpec {
  path: string;
  select?: FieldProjectionInput | undefined;
}

export type PopulateInput = string | PopulatePathSpec | ReadonlyArray<string | PopulatePathSpec>;

export interface NormalizedPopulateSpec {
  path: string;
  relation: SchemaRelationDefinition;
  select?: FieldProjectionInput | undefined;
}

export interface ParsedFieldProjection {
  mode: 'all' | 'include' | 'exclude';
  fields: string[];
  excludeId: boolean;
}

/**
 * Parses Mongo/Mongoose-style select projections (`'name email'`, `['-passwordHash']`, or `{ name: 1 }`).
 */
export function parseFieldProjection(
  select: FieldProjectionInput | undefined
): ParsedFieldProjection {
  if (select === undefined) {
    return { mode: 'all', fields: [], excludeId: false };
  }

  const includes = new Set<string>();
  const excludes = new Set<string>();

  if (typeof select === 'string' || Array.isArray(select)) {
    const rawTokens =
      typeof select === 'string'
        ? select
            .split(/[\s,]+/)
            .map((t) => t.trim())
            .filter(Boolean)
        : (select as readonly unknown[]).map((t) => {
            if (typeof t !== 'string') {
              throw new ValidationError('Projection array elements must be strings.');
            }
            return t.trim();
          });

    for (const token of rawTokens) {
      if (!token) continue;
      if (token.startsWith('-')) {
        const clean = token.slice(1).trim();
        if (!clean) throw new ValidationError(`Invalid projection token "${token}".`);
        excludes.add(clean);
      } else if (token.startsWith('+')) {
        const clean = token.slice(1).trim();
        if (!clean) throw new ValidationError(`Invalid projection token "${token}".`);
        includes.add(clean);
      } else {
        includes.add(token);
      }
    }
  } else if (typeof select === 'object' && select !== null) {
    for (const [k, rawVal] of Object.entries(select)) {
      const cleanKey = k.trim();
      if (!cleanKey) continue;
      if (rawVal === 1 || rawVal === true) {
        includes.add(cleanKey);
      } else if (rawVal === 0 || rawVal === false) {
        excludes.add(cleanKey);
      } else {
        throw new ValidationError(`Projection value for "${k}" must be 1, 0, true, or false.`);
      }
    }
  } else {
    throw new ValidationError('Projection select must be a string, string array, or object.');
  }

  if (includes.size === 0 && excludes.size === 0) {
    return { mode: 'all', fields: [], excludeId: false };
  }

  const excludesWithoutId = [...excludes].filter((f) => f !== '_id');
  if (includes.size > 0 && excludesWithoutId.length > 0) {
    throw new ValidationError(
      'Projection cannot mix inclusion and exclusion fields (except excluding "_id").'
    );
  }

  if (includes.size > 0) {
    return {
      mode: 'include',
      fields: [...includes],
      excludeId: excludes.has('_id') && !includes.has('_id'),
    };
  }

  return {
    mode: 'exclude',
    fields: [...excludes],
    excludeId: excludes.has('_id'),
  };
}

function setNestedTarget(
  target: Record<string, unknown>,
  segments: readonly string[],
  value: unknown
): void {
  let cursor = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    const existing = cursor[seg];
    if (typeof existing !== 'object' || existing === null || Array.isArray(existing)) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  cursor[segments[segments.length - 1]!] = structuredClone(value);
}

function deleteNestedTarget(target: Record<string, unknown>, segments: readonly string[]): void {
  let cursor: unknown = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) return;
    cursor = (cursor as Record<string, unknown>)[seg];
  }
  if (typeof cursor === 'object' && cursor !== null && !Array.isArray(cursor)) {
    delete (cursor as Record<string, unknown>)[segments[segments.length - 1]!];
  }
}

/**
 * Returns a projected shallow/deep copy of `doc` without mutating the source cached object.
 */
export function applyFieldProjection(
  doc: Record<string, unknown>,
  select: FieldProjectionInput | undefined
): Record<string, unknown> {
  const parsed = parseFieldProjection(select);
  if (parsed.mode === 'all') {
    return structuredClone(doc);
  }

  if (parsed.mode === 'include') {
    const out: Record<string, unknown> = {};
    if (!parsed.excludeId && Object.prototype.hasOwnProperty.call(doc, '_id')) {
      out['_id'] = doc['_id'];
    }
    for (const fieldPath of parsed.fields) {
      const val = getFieldValueByDotPath(doc, fieldPath);
      if (val !== undefined) {
        setNestedTarget(out, fieldPath.split('.'), val);
      }
    }
    return out;
  }

  const out = structuredClone(doc);
  for (const fieldPath of parsed.fields) {
    deleteNestedTarget(out, fieldPath.split('.'));
  }
  return out;
}

/**
 * Normalizes `?populate=` strings or descriptor arrays and enforces declared single-hop schema refs.
 */
export function normalizePopulateInput(
  input: PopulateInput | undefined,
  schema: Schema | undefined
): NormalizedPopulateSpec[] {
  if (input === undefined) return [];

  const rawItems: Array<{ path: string; select?: FieldProjectionInput | undefined }> = [];
  if (typeof input === 'string') {
    for (const part of input
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)) {
      rawItems.push({ path: part });
    }
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string') {
        for (const part of item
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)) {
          rawItems.push({ path: part });
        }
      } else if (typeof item === 'object' && item !== null) {
        const spec = item as PopulatePathSpec;
        if (typeof spec.path !== 'string' || !spec.path.trim()) {
          throw new ValidationError('Each populate entry must specify a non-empty string "path".');
        }
        rawItems.push({ path: spec.path.trim(), select: spec.select });
      } else {
        throw new ValidationError(
          'Populate array items must be strings or { path, select } objects.'
        );
      }
    }
  } else if (typeof input === 'object' && input !== null) {
    const spec = input as PopulatePathSpec;
    if (typeof spec.path !== 'string' || !spec.path.trim()) {
      throw new ValidationError('Populate object must specify a non-empty string "path".');
    }
    rawItems.push({ path: spec.path.trim(), select: spec.select });
  } else {
    throw new ValidationError('Invalid populate specification.');
  }

  if (rawItems.length === 0) return [];
  if (!schema) {
    throw new ValidationError(
      'Cannot populate references on a collection without a registered schema.'
    );
  }

  const relations = schema.getRelations();
  const relMap = new Map(relations.map((r) => [r.fieldPath, r]));
  const deduped = new Map<string, NormalizedPopulateSpec>();

  for (const item of rawItems) {
    const rel = relMap.get(item.path);
    if (!rel) {
      throw new ValidationError(
        `Populate path "${item.path}" must match a declared single-hop ref on the schema.`
      );
    }
    // Pre-validate projection syntax even if 0 records are returned
    parseFieldProjection(item.select);
    deduped.set(item.path, {
      path: item.path,
      relation: rel,
      select: item.select,
    });
  }

  return [...deduped.values()];
}

function setFieldValueByDotPathMut(
  doc: Record<string, unknown>,
  fieldPath: string,
  value: unknown
): void {
  const segs = fieldPath.split('.');
  let cursor: Record<string, unknown> = doc;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]!;
    const child = cursor[seg];
    if (typeof child !== 'object' || child === null || Array.isArray(child)) {
      return;
    }
    cursor = child as Record<string, unknown>;
  }
  cursor[segs[segs.length - 1]!] = value;
}

/**
 * Hydrates single-hop `ref` fields across a bounded batch of documents, deduplicating unique target IDs,
 * enforcing RBAC on target collections, capping total unique reads (`maxPopulateIds`), and applying `select`.
 */
export async function populateDocumentBatch(options: {
  database: string;
  collection: string;
  schema: Schema | undefined;
  records: readonly DocumentResult[];
  populate: PopulateInput;
  maxPopulateIds: number;
  concurrency?: number | undefined;
  bypassCache?: boolean | undefined;
  signal?: AbortSignal | undefined;
  authorizeTarget?:
    ((target: { database: string; collection: string }) => Promise<void> | void) | undefined;
  fetchTargetDocument: (target: {
    database: string;
    collection: string;
    id: string;
    bypassCache?: boolean | undefined;
    signal?: AbortSignal | undefined;
  }) => Promise<DocumentResult | null>;
}): Promise<DocumentResult[]> {
  const specs = normalizePopulateInput(options.populate, options.schema);
  if (specs.length === 0) {
    return options.records.map((r) => ({ ...r, document: structuredClone(r.document) }));
  }

  // Enforce RBAC target read permissions before inspecting or fetching any records
  const checkedCollections = new Set<string>();
  for (const spec of specs) {
    const targetDb = spec.relation.targetDatabase ?? options.database;
    const colKey = `${targetDb}:${spec.relation.targetCollection}`;
    if (!checkedCollections.has(colKey)) {
      checkedCollections.add(colKey);
      await options.authorizeTarget?.({
        database: targetDb,
        collection: spec.relation.targetCollection,
      });
    }
  }

  if (options.records.length === 0) {
    return [];
  }

  const maxIds = Math.max(1, options.maxPopulateIds);
  const uniqueTargets = new Map<string, { database: string; collection: string; id: string }>();
  const trackTarget = (database: string, collection: string, id: string): void => {
    const k = `${database}:${collection}:${id}`;
    if (uniqueTargets.has(k)) return;
    uniqueTargets.set(k, { database, collection, id });
    if (uniqueTargets.size > maxIds) {
      throw new ValidationError(`Populate unique target ID count exceeds limit (${maxIds}).`, {
        limit: maxIds,
        actual: uniqueTargets.size,
      });
    }
  };

  for (const rec of options.records) {
    for (const spec of specs) {
      const targetDb = spec.relation.targetDatabase ?? options.database;
      const val = getFieldValueByDotPath(rec.document, spec.relation.fieldPath);
      if (spec.relation.isArray) {
        if (!Array.isArray(val)) continue;
        for (const entry of val) {
          if (typeof entry === 'string' && isValidObjectId(entry)) {
            trackTarget(targetDb, spec.relation.targetCollection, entry);
          }
        }
      } else if (typeof val === 'string' && isValidObjectId(val)) {
        trackTarget(targetDb, spec.relation.targetCollection, val);
      }
    }
  }

  const fetched = new Map<string, Record<string, unknown> | null>();
  const queue = [...uniqueTargets.entries()];
  const workerCount = Math.min(Math.max(1, options.concurrency ?? 8), queue.length);

  if (workerCount > 0) {
    let cursorIdx = 0;
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursorIdx < queue.length) {
        const idx = cursorIdx++;
        const [tupleKey, target] = queue[idx]!;
        try {
          const hit = await options.fetchTargetDocument({
            database: target.database,
            collection: target.collection,
            id: target.id,
            bypassCache: options.bypassCache,
            signal: options.signal,
          });
          fetched.set(tupleKey, hit ? hit.document : null);
        } catch (err) {
          if (err instanceof NotFoundError) {
            fetched.set(tupleKey, null);
          } else {
            throw err;
          }
        }
      }
    });
    await Promise.all(workers);
  }

  return options.records.map((rec) => {
    const clonedDoc = structuredClone(rec.document);
    for (const spec of specs) {
      const targetDb = spec.relation.targetDatabase ?? options.database;
      const rawVal = getFieldValueByDotPath(clonedDoc, spec.relation.fieldPath);
      if (spec.relation.isArray) {
        if (!Array.isArray(rawVal)) continue;
        const populatedArr = (rawVal as unknown[]).map((entry): unknown => {
          if (typeof entry !== 'string' || !isValidObjectId(entry)) {
            return entry;
          }
          const hitDoc = fetched.get(`${targetDb}:${spec.relation.targetCollection}:${entry}`);
          return hitDoc ? applyFieldProjection(hitDoc, spec.select) : null;
        });
        setFieldValueByDotPathMut(clonedDoc, spec.relation.fieldPath, populatedArr);
      } else if (typeof rawVal === 'string' && isValidObjectId(rawVal)) {
        const hitDoc = fetched.get(`${targetDb}:${spec.relation.targetCollection}:${rawVal}`);
        setFieldValueByDotPathMut(
          clonedDoc,
          spec.relation.fieldPath,
          hitDoc ? applyFieldProjection(hitDoc, spec.select) : null
        );
      }
    }
    return {
      ...rec,
      document: clonedDoc,
    };
  });
}
