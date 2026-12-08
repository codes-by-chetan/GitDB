import {
  sha256Hex,
  uniqueIndexMarkerPath,
  type NormalizedIndexDefinition,
  type Schema,
} from '@gitdb/schema';
import { uniqueLockKey } from '../concurrency/doc-locks.js';

export interface UniqueIndexMarkerPayload {
  version: 1;
  indexName: string;
  docId: string;
  updatedAt: string;
}

export interface DerivedUniqueTarget {
  index: NormalizedIndexDefinition;
  keyHash: string;
  markerPath: string;
  lockKey: string;
  markerPayload: UniqueIndexMarkerPayload;
}

function getFieldValueByPath(doc: Record<string, unknown>, dotPath: string): unknown {
  let cursor: unknown = doc;
  for (const seg of dotPath.split('.')) {
    if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(cursor, seg)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[seg];
  }
  return cursor;
}

function encodeTypedKeySegment(value: unknown, caseInsensitive: boolean): unknown {
  if (value === undefined || value === null) {
    return ['n', null];
  }
  if (typeof value === 'string') {
    return ['s', caseInsensitive ? value.toLowerCase() : value];
  }
  if (typeof value === 'number') {
    return ['num', value];
  }
  if (typeof value === 'boolean') {
    return ['b', value];
  }
  if (value instanceof Date) {
    return ['d', value.toISOString()];
  }
  return ['j', JSON.stringify(value)];
}

/**
 * Computes the canonical type-tagged SHA-256 key hash for an index entry, or returns `null`
 * when omitted/null fields are excluded by a `sparse: true` index.
 */
export function canonicalIndexKey(
  doc: Record<string, unknown>,
  index: NormalizedIndexDefinition
): { keyHash: string; tuple: unknown[] } | null {
  const fieldNames = Object.keys(index.fields);
  const rawValues = fieldNames.map((f) => getFieldValueByPath(doc, f));

  if (index.sparse) {
    const hasAnyValue = rawValues.some((v) => v !== undefined && v !== null);
    if (!hasAnyValue) {
      return null;
    }
  }

  const tuple = rawValues.map((v) => encodeTypedKeySegment(v, index.caseInsensitive));
  const keyHash = sha256Hex(JSON.stringify(tuple));
  return { keyHash, tuple };
}

/**
 * Computes all sharded unique reservation targets for a document against a schema's unique indexes.
 */
export function deriveUniqueTargetsForDocument(
  database: string,
  collection: string,
  schema: Schema | undefined,
  doc: Record<string, unknown>,
  docId: string,
  updatedAt: string
): DerivedUniqueTarget[] {
  if (!schema) return [];
  const uniqueIndexes = schema.getUniqueIndexes();
  if (uniqueIndexes.length === 0) return [];

  const targets: DerivedUniqueTarget[] = [];
  for (const index of uniqueIndexes) {
    const computed = canonicalIndexKey(doc, index);
    if (!computed) continue;
    targets.push({
      index,
      keyHash: computed.keyHash,
      markerPath: uniqueIndexMarkerPath(database, collection, index.name, computed.keyHash),
      lockKey: uniqueLockKey(database, collection, index.name, computed.keyHash),
      markerPayload: {
        version: 1,
        indexName: index.name,
        docId,
        updatedAt,
      },
    });
  }
  return targets;
}
