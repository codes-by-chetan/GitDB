import {
  isValidObjectId,
  reverseRelationOverflowPath,
  reverseRelationPath,
  sha256Hex,
  type Schema,
  type SchemaRelationDefinition,
} from '@gitdb/schema';
import { relationLockKey } from '../concurrency/doc-locks.js';
import type { CommitBatchOperation, StorageProvider } from '../storage/provider.js';

export const DEFAULT_REVERSE_REF_PAGE_SIZE = 500;

export interface ReverseReferenceFile {
  version: 1;
  parentId: string;
  refs: Record<string, string[]>;
  overflowPages?: Record<string, number[]> | undefined;
}

export interface ReverseReferenceOverflowPage {
  version: 1;
  parentId: string;
  sourceKey: string;
  page: number;
  ids: string[];
}

export interface ExtractedDocumentRef {
  relation: SchemaRelationDefinition;
  sourceKey: string;
  targetDatabase: string;
  targetCollection: string;
  parentId: string;
  reversePath: string;
  lockKey: string;
}

export interface ReverseReferenceDelta {
  targetDatabase: string;
  targetCollection: string;
  parentId: string;
  sourceKey: string;
  addChildId?: string | undefined;
  removeChildId?: string | undefined;
}

export interface LoadedReverseReferences {
  exists: boolean;
  primaryPath: string;
  primaryRevision: string | null;
  bySourceKey: Map<string, string[]>;
  allFilePaths: string[];
}

export function makeSourceKey(sourceDb: string, sourceCol: string, fieldPath: string): string {
  return `${sourceDb}.${sourceCol}.${fieldPath}`;
}

export function parseSourceKey(
  sourceKey: string
): { sourceDb: string; sourceCol: string; fieldPath: string } | null {
  const firstDot = sourceKey.indexOf('.');
  if (firstDot <= 0) return null;
  const secondDot = sourceKey.indexOf('.', firstDot + 1);
  if (secondDot <= firstDot + 1) return null;
  const sourceDb = sourceKey.slice(0, firstDot);
  const sourceCol = sourceKey.slice(firstDot + 1, secondDot);
  const fieldPath = sourceKey.slice(secondDot + 1);
  if (!fieldPath) return null;
  return { sourceDb, sourceCol, fieldPath };
}

export function sourceKeyShortHash(sourceKey: string): string {
  return sha256Hex(sourceKey).slice(0, 16);
}

export function getFieldValueByDotPath(doc: Record<string, unknown>, dotPath: string): unknown {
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

export function setOrRemoveRefInDocument(
  doc: Record<string, unknown>,
  fieldPath: string,
  isArray: boolean,
  parentIdToClear: string
): Record<string, unknown> {
  const cloned = structuredClone(doc);
  const segments = fieldPath.split('.');
  let cursor: Record<string, unknown> = cloned;

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    const next = cursor[seg];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) {
      return cloned;
    }
    cursor = next as Record<string, unknown>;
  }

  const leaf = segments[segments.length - 1]!;
  if (isArray) {
    const current = cursor[leaf];
    if (Array.isArray(current)) {
      cursor[leaf] = current.filter((item) => item !== parentIdToClear);
    }
  } else if (cursor[leaf] === parentIdToClear) {
    cursor[leaf] = null;
  }

  return cloned;
}

/**
 * Extracts deduplicated parent reference targets declared in `schema.getRelations()` for a document.
 */
export function extractDocumentRefs(
  sourceDb: string,
  sourceCol: string,
  schema: Schema | undefined,
  doc: Record<string, unknown>
): ExtractedDocumentRef[] {
  if (!schema) return [];
  const relations = schema.getRelations();
  if (relations.length === 0) return [];

  const refs: ExtractedDocumentRef[] = [];
  const dedupe = new Set<string>();

  for (const rel of relations) {
    const targetDb = rel.targetDatabase ?? sourceDb;
    const sourceKey = makeSourceKey(sourceDb, sourceCol, rel.fieldPath);
    const val = getFieldValueByDotPath(doc, rel.fieldPath);

    if (rel.isArray) {
      if (!Array.isArray(val)) continue;
      for (const item of val) {
        if (typeof item !== 'string' || !isValidObjectId(item)) continue;
        const k = `${sourceKey}:${targetDb}:${rel.targetCollection}:${item}`;
        if (dedupe.has(k)) continue;
        dedupe.add(k);
        refs.push({
          relation: rel,
          sourceKey,
          targetDatabase: targetDb,
          targetCollection: rel.targetCollection,
          parentId: item,
          reversePath: reverseRelationPath(targetDb, rel.targetCollection, item),
          lockKey: relationLockKey(targetDb, rel.targetCollection, item),
        });
      }
    } else if (typeof val === 'string' && isValidObjectId(val)) {
      const k = `${sourceKey}:${targetDb}:${rel.targetCollection}:${val}`;
      if (dedupe.has(k)) continue;
      dedupe.add(k);
      refs.push({
        relation: rel,
        sourceKey,
        targetDatabase: targetDb,
        targetCollection: rel.targetCollection,
        parentId: val,
        reversePath: reverseRelationPath(targetDb, rel.targetCollection, val),
        lockKey: relationLockKey(targetDb, rel.targetCollection, val),
      });
    }
  }

  return refs;
}

function parseReverseFile(
  raw: Record<string, unknown> | undefined,
  parentId: string
): ReverseReferenceFile {
  const refs: Record<string, string[]> = {};
  const overflowPages: Record<string, number[]> = {};

  if (
    raw &&
    typeof raw['refs'] === 'object' &&
    raw['refs'] !== null &&
    !Array.isArray(raw['refs'])
  ) {
    for (const [k, v] of Object.entries(raw['refs'] as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        const clean = v.filter((id): id is string => typeof id === 'string');
        if (clean.length > 0) {
          refs[k] = clean;
        }
      }
    }
  }

  if (
    raw &&
    typeof raw['overflowPages'] === 'object' &&
    raw['overflowPages'] !== null &&
    !Array.isArray(raw['overflowPages'])
  ) {
    for (const [k, v] of Object.entries(raw['overflowPages'] as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        const clean = v
          .filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1)
          .sort((a, b) => a - b);
        if (clean.length > 0) {
          overflowPages[k] = clean;
        }
      }
    }
  }

  return {
    version: 1,
    parentId,
    refs,
    ...(Object.keys(overflowPages).length > 0 ? { overflowPages } : {}),
  };
}

function parseOverflowPage(
  raw: Record<string, unknown> | undefined,
  parentId: string,
  sourceKey: string,
  page: number
): ReverseReferenceOverflowPage {
  const ids =
    raw && Array.isArray(raw['ids'])
      ? (raw['ids'] as unknown[]).filter((id): id is string => typeof id === 'string')
      : [];
  return {
    version: 1,
    parentId,
    sourceKey,
    page,
    ids,
  };
}

/**
 * Loads all reverse references (primary file + overflow pages) pointing at `(database, collection, parentId)`.
 */
export async function loadReverseReferencesForParent(
  provider: StorageProvider,
  options: {
    database: string;
    collection: string;
    parentId: string;
    signal?: AbortSignal | undefined;
  }
): Promise<LoadedReverseReferences> {
  const primaryPath = reverseRelationPath(options.database, options.collection, options.parentId);
  const primaryDoc = await provider.getDocument(primaryPath, options.signal);
  if (!primaryDoc) {
    return {
      exists: false,
      primaryPath,
      primaryRevision: null,
      bySourceKey: new Map(),
      allFilePaths: [],
    };
  }

  const parsed = parseReverseFile(primaryDoc.value, options.parentId);
  const allFilePaths = [primaryPath];
  const bySourceKey = new Map<string, string[]>();

  for (const [srcKey, inlineIds] of Object.entries(parsed.refs)) {
    bySourceKey.set(srcKey, [...inlineIds]);
  }

  if (parsed.overflowPages) {
    for (const [srcKey, pageNums] of Object.entries(parsed.overflowPages)) {
      const sHash = sourceKeyShortHash(srcKey);
      const list = bySourceKey.get(srcKey) ?? [];
      for (const pageNum of pageNums) {
        const pPath = reverseRelationOverflowPath(
          options.database,
          options.collection,
          options.parentId,
          sHash,
          pageNum
        );
        allFilePaths.push(pPath);
        const pageDoc = await provider.getDocument(pPath, options.signal);
        if (pageDoc) {
          const parsedPage = parseOverflowPage(pageDoc.value, options.parentId, srcKey, pageNum);
          for (const id of parsedPage.ids) {
            if (!list.includes(id)) {
              list.push(id);
            }
          }
        }
      }
      if (list.length > 0) {
        bySourceKey.set(srcKey, list);
      }
    }
  }

  return {
    exists: true,
    primaryPath,
    primaryRevision: primaryDoc.revision,
    bySourceKey,
    allFilePaths,
  };
}

interface ParentDeltaGroup {
  targetDatabase: string;
  targetCollection: string;
  parentId: string;
  reversePath: string;
  bySourceKey: Map<string, { adds: Set<string>; removes: Set<string> }>;
}

/**
 * Produces coalesced `put`/`delete` operations for reverse-reference primary files and overflow pages
 * without rewriting unrelated shards or emitting duplicate path operations.
 */
export async function stageReverseReferenceMutations(
  provider: StorageProvider,
  deltas: readonly ReverseReferenceDelta[],
  options: { pageSize?: number | undefined; signal?: AbortSignal | undefined } = {}
): Promise<CommitBatchOperation[]> {
  if (deltas.length === 0) return [];
  const pageSize = Math.max(1, options.pageSize ?? DEFAULT_REVERSE_REF_PAGE_SIZE);
  const groups = new Map<string, ParentDeltaGroup>();

  for (const d of deltas) {
    const revPath = reverseRelationPath(d.targetDatabase, d.targetCollection, d.parentId);
    let group = groups.get(revPath);
    if (!group) {
      group = {
        targetDatabase: d.targetDatabase,
        targetCollection: d.targetCollection,
        parentId: d.parentId,
        reversePath: revPath,
        bySourceKey: new Map(),
      };
      groups.set(revPath, group);
    }
    let srcGroup = group.bySourceKey.get(d.sourceKey);
    if (!srcGroup) {
      srcGroup = { adds: new Set(), removes: new Set() };
      group.bySourceKey.set(d.sourceKey, srcGroup);
    }
    if (d.removeChildId) {
      srcGroup.adds.delete(d.removeChildId);
      srcGroup.removes.add(d.removeChildId);
    }
    if (d.addChildId) {
      srcGroup.removes.delete(d.addChildId);
      srcGroup.adds.add(d.addChildId);
    }
  }

  const operations: CommitBatchOperation[] = [];

  for (const group of groups.values()) {
    const existingDoc = await provider.getDocument(group.reversePath, options.signal);
    const primaryRev = existingDoc?.revision ?? null;
    const primary = parseReverseFile(existingDoc?.value, group.parentId);
    const overflowPages: Record<string, number[]> = { ...(primary.overflowPages ?? {}) };

    for (const [srcKey, changes] of group.bySourceKey.entries()) {
      if (changes.adds.size === 0 && changes.removes.size === 0) continue;

      const sHash = sourceKeyShortHash(srcKey);
      const inlineIds = primary.refs[srcKey] ? [...primary.refs[srcKey]] : [];
      const activePages = overflowPages[srcKey] ? [...overflowPages[srcKey]] : [];

      const loadedOverflow = new Map<
        number,
        { revision: string | null; path: string; ids: string[]; dirty: boolean }
      >();

      const loadPage = async (pageNum: number) => {
        let cached = loadedOverflow.get(pageNum);
        if (cached) return cached;
        const pPath = reverseRelationOverflowPath(
          group.targetDatabase,
          group.targetCollection,
          group.parentId,
          sHash,
          pageNum
        );
        const doc = activePages.includes(pageNum)
          ? await provider.getDocument(pPath, options.signal)
          : null;
        cached = {
          revision: doc?.revision ?? null,
          path: pPath,
          ids: parseOverflowPage(doc?.value, group.parentId, srcKey, pageNum).ids,
          dirty: false,
        };
        loadedOverflow.set(pageNum, cached);
        return cached;
      };

      // 1. Removals
      let nextInline = inlineIds.filter((id) => !changes.removes.has(id));
      for (const pNum of [...activePages]) {
        const pg = await loadPage(pNum);
        const filtered = pg.ids.filter((id) => !changes.removes.has(id));
        if (filtered.length !== pg.ids.length) {
          pg.ids = filtered;
          pg.dirty = true;
        }
      }

      // Check existing IDs across overflow if additions exist so we deduplicate cleanly
      const knownIds = new Set<string>(nextInline);
      if (changes.adds.size > 0 && activePages.length > 0) {
        for (const pNum of activePages) {
          const pg = await loadPage(pNum);
          for (const id of pg.ids) knownIds.add(id);
        }
      }

      // 2. Additions
      for (const addId of changes.adds) {
        if (knownIds.has(addId)) continue;
        knownIds.add(addId);
        if (nextInline.length < pageSize) {
          nextInline.push(addId);
          nextInline.sort();
          continue;
        }
        // Find overflow page with space or allocate next page
        let targetPageNum: number | undefined;
        for (const pNum of activePages) {
          const pg = await loadPage(pNum);
          if (pg.ids.length < pageSize) {
            targetPageNum = pNum;
            break;
          }
        }
        if (targetPageNum === undefined) {
          targetPageNum = activePages.length > 0 ? activePages[activePages.length - 1]! + 1 : 1;
          activePages.push(targetPageNum);
          activePages.sort((a, b) => a - b);
        }
        const pg = await loadPage(targetPageNum);
        pg.ids.push(addId);
        pg.ids.sort();
        pg.dirty = true;
      }

      // Promote first overflow page back inline BEFORE serializing overflow ops so each path emits once
      const remainingPages: number[] = [];
      for (const pNum of activePages) {
        const pg = loadedOverflow.get(pNum);
        if (pg && pg.ids.length === 0) {
          if (pg.revision !== null) {
            operations.push({ kind: 'delete', path: pg.path, allowMissing: true });
          }
          continue;
        }
        remainingPages.push(pNum);
      }

      if (nextInline.length === 0 && remainingPages.length > 0) {
        const firstPageNum = remainingPages[0]!;
        const firstOverflow = await loadPage(firstPageNum);
        nextInline = firstOverflow.ids.slice(0, pageSize);
        const rem = firstOverflow.ids.slice(pageSize);
        firstOverflow.ids = rem;
        firstOverflow.dirty = true;
        if (rem.length === 0) {
          remainingPages.shift();
          if (firstOverflow.revision !== null) {
            operations.push({ kind: 'delete', path: firstOverflow.path, allowMissing: true });
          }
        }
      }

      for (const pNum of remainingPages) {
        const pg = loadedOverflow.get(pNum);
        if (!pg || !pg.dirty) continue;
        const obj: ReverseReferenceOverflowPage = {
          version: 1,
          parentId: group.parentId,
          sourceKey: srcKey,
          page: pNum,
          ids: pg.ids,
        };
        operations.push({
          kind: 'put',
          path: pg.path,
          content: JSON.stringify(obj, null, 2) + '\n',
          precondition: pg.revision
            ? { kind: 'revision', revision: pg.revision }
            : { kind: 'absent' },
        });
      }

      if (nextInline.length === 0) {
        delete primary.refs[srcKey];
      } else {
        primary.refs[srcKey] = nextInline;
      }

      if (remainingPages.length === 0) {
        delete overflowPages[srcKey];
      } else {
        overflowPages[srcKey] = remainingPages;
      }
    }

    const hasRefs = Object.keys(primary.refs).length > 0;
    const hasOverflow = Object.keys(overflowPages).length > 0;
    if (!hasRefs && !hasOverflow) {
      if (primaryRev !== null) {
        operations.push({ kind: 'delete', path: group.reversePath, allowMissing: true });
      }
    } else {
      const nextPrimary: ReverseReferenceFile = {
        version: 1,
        parentId: group.parentId,
        refs: primary.refs,
        ...(hasOverflow ? { overflowPages } : {}),
      };
      operations.push({
        kind: 'put',
        path: group.reversePath,
        content: JSON.stringify(nextPrimary, null, 2) + '\n',
        precondition: primaryRev ? { kind: 'revision', revision: primaryRev } : { kind: 'absent' },
      });
    }
  }

  return operations;
}
