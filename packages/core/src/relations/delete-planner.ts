import { validateReplace, type Schema } from '@gitdb/schema';
import { docLockKey, relationLockKey } from '../concurrency/doc-locks.js';
import type { BatchDocumentMutation } from '../engine.js';
import {
  CascadeLimitError,
  NotFoundError,
  PreconditionFailedError,
  ReferentialIntegrityError,
  ValidationError,
} from '../errors/domain-error.js';
import {
  deriveSecondaryTargetsForDocument,
  stageSecondaryIndexMutations,
  type DerivedSecondaryTarget,
} from '../indexes/secondary-index.js';
import { deriveUniqueTargetsForDocument } from '../indexes/unique-keys.js';
import type { StorageProvider } from '../storage/provider.js';
import {
  extractDocumentRefs,
  loadReverseReferencesForParent,
  parseSourceKey,
  setOrRemoveRefInDocument,
  stageReverseReferenceMutations,
  type LoadedReverseReferences,
  type ReverseReferenceDelta,
} from './reverse-index.js';

export interface DeletePlannerContext {
  provider: StorageProvider;
  getSchema: (collection: string, database: string) => Schema | undefined;
  derivePath: (database: string, collection: string, id: string) => string;
  limits: {
    maxCascadeDocs: number;
    maxCascadeDepth: number;
    maxDocumentBytes: number;
    maxNestingDepth: number;
    maxBatchOps?: number | undefined;
  };
  secondaryBucketPageSize: number;
  reverseRefPageSize: number;
}

export interface PlannedDeleteNode {
  database: string;
  collection: string;
  id: string;
  path: string;
  revision: string;
  doc: Record<string, unknown>;
  schema: Schema | undefined;
  reverseRefs: LoadedReverseReferences;
  depth: number;
}

export interface PlannedSetNullTarget {
  database: string;
  collection: string;
  id: string;
  path: string;
  revision: string;
  doc: Record<string, unknown>;
  schema: Schema | undefined;
  removals: Array<{ fieldPath: string; isArray: boolean; parentId: string }>;
}

export interface PreparedDeletePlan {
  rootNode: PlannedDeleteNode;
  toDeleteNodes: Map<string, PlannedDeleteNode>;
  setNullTargets: Map<string, PlannedSetNullTarget>;
  reverseSnapshots: Map<string, { primaryPath: string; primaryRevision: string | null }>;
  lockKeys: string[];
}

function docNodeKey(database: string, collection: string, id: string): string {
  return `${database}:${collection}:${id}`;
}

/**
 * Discovers the full closure of `restrict`, `setNull`, and `cascade` operations required for deleting
 * `(database, collection, id)` along with every lock key and optimistic snapshot revision.
 */
export async function discoverDeletePlan(
  ctx: DeletePlannerContext,
  options: {
    database: string;
    collection: string;
    id: string;
    expectedRevision?: string | undefined;
    signal?: AbortSignal | undefined;
  }
): Promise<PreparedDeletePlan> {
  return discoverBatchDeletePlan(ctx, {
    database: options.database,
    collection: options.collection,
    ids: [options.id],
    expectedRevision: options.expectedRevision,
    signal: options.signal,
  });
}

/**
 * Multi-root delete planner enabling both single-document delete and atomic `deleteMany`
 * with unified referential integrity (`restrict`, `setNull`, `cascade`) and caps.
 */
export async function discoverBatchDeletePlan(
  ctx: DeletePlannerContext,
  options: {
    database: string;
    collection: string;
    ids: readonly string[];
    expectedRevision?: string | undefined;
    signal?: AbortSignal | undefined;
  }
): Promise<PreparedDeletePlan> {
  const uniqueRootIds = [...new Set(options.ids)];
  if (uniqueRootIds.length === 0) {
    throw new NotFoundError('Cannot plan delete for an empty document ID list.');
  }
  const primaryId = uniqueRootIds[0]!;

  const maxCascadeDocs = Math.max(1, ctx.limits.maxCascadeDocs);
  const maxCascadeDepth = Math.max(1, ctx.limits.maxCascadeDepth);

  const toDeleteNodes = new Map<string, PlannedDeleteNode>();
  const setNullTargets = new Map<string, PlannedSetNullTarget>();
  const reverseSnapshots = new Map<
    string,
    { primaryPath: string; primaryRevision: string | null }
  >();
  const lockSet = new Set<string>();

  const loadNode = async (
    database: string,
    collection: string,
    id: string,
    depth: number
  ): Promise<PlannedDeleteNode | null> => {
    const path = ctx.derivePath(database, collection, id);
    const stored = await ctx.provider.getDocument(path, options.signal);
    if (!stored) return null;

    if (depth === 0 && options.expectedRevision && options.expectedRevision !== stored.revision) {
      throw new PreconditionFailedError('Document revision does not match If-Match.', {
        expectedRevision: options.expectedRevision,
        currentRevision: stored.revision,
      });
    }

    const schema = ctx.getSchema(collection, database);
    const reverseRefs = await loadReverseReferencesForParent(ctx.provider, {
      database,
      collection,
      parentId: id,
      signal: options.signal,
    });
    reverseSnapshots.set(reverseRefs.primaryPath, {
      primaryPath: reverseRefs.primaryPath,
      primaryRevision: reverseRefs.primaryRevision,
    });

    lockSet.add(docLockKey(database, collection, id));
    lockSet.add(relationLockKey(database, collection, id));

    const updatedAt =
      typeof stored.value['updatedAt'] === 'string'
        ? stored.value['updatedAt']
        : new Date().toISOString();
    for (const u of deriveUniqueTargetsForDocument(
      database,
      collection,
      schema,
      stored.value,
      id,
      updatedAt
    )) {
      lockSet.add(u.lockKey);
    }
    for (const s of deriveSecondaryTargetsForDocument(
      database,
      collection,
      schema,
      stored.value,
      id,
      updatedAt
    )) {
      lockSet.add(s.lockKey);
    }
    for (const outRef of extractDocumentRefs(database, collection, schema, stored.value)) {
      lockSet.add(outRef.lockKey);
    }

    return {
      database,
      collection,
      id,
      path,
      revision: stored.revision,
      doc: stored.value,
      schema,
      reverseRefs,
      depth,
    };
  };

  let primaryRootNode: PlannedDeleteNode | null = null;
  const queue: PlannedDeleteNode[] = [];
  for (const rootId of uniqueRootIds) {
    const node = await loadNode(options.database, options.collection, rootId, 0);
    if (!node) {
      throw new NotFoundError(`Document "${rootId}" not found in "${options.collection}".`);
    }
    primaryRootNode ??= node;
    toDeleteNodes.set(docNodeKey(node.database, node.collection, node.id), node);
    queue.push(node);
  }
  const rootNode = primaryRootNode!;
  const restrictBlockers: Array<{
    sourceDatabase: string;
    sourceCollection: string;
    fieldPath: string;
    childCount: number;
  }> = [];

  while (queue.length > 0) {
    const current = queue.shift()!;

    for (const [sourceKey, rawChildIds] of current.reverseRefs.bySourceKey.entries()) {
      const parsedSrc = parseSourceKey(sourceKey);
      if (!parsedSrc) continue;
      const { sourceDb, sourceCol, fieldPath } = parsedSrc;
      const srcSchema = ctx.getSchema(sourceCol, sourceDb);
      const rel = srcSchema?.getRelations().find((r) => r.fieldPath === fieldPath);
      const policy = rel?.onDelete ?? 'restrict';

      const pendingChildIds = rawChildIds.filter(
        (cid) => !toDeleteNodes.has(docNodeKey(sourceDb, sourceCol, cid))
      );
      if (pendingChildIds.length === 0) continue;

      if (policy === 'restrict') {
        let liveCount = 0;
        for (const cid of pendingChildIds) {
          const cPath = ctx.derivePath(sourceDb, sourceCol, cid);
          const childStored = await ctx.provider.getDocument(cPath, options.signal);
          if (childStored) {
            liveCount += 1;
          }
        }
        if (liveCount > 0) {
          restrictBlockers.push({
            sourceDatabase: sourceDb,
            sourceCollection: sourceCol,
            fieldPath,
            childCount: liveCount,
          });
        }
        continue;
      }

      if (policy === 'setNull') {
        for (const cid of pendingChildIds) {
          const cKey = docNodeKey(sourceDb, sourceCol, cid);
          let target = setNullTargets.get(cKey);
          if (!target) {
            const cPath = ctx.derivePath(sourceDb, sourceCol, cid);
            const childStored = await ctx.provider.getDocument(cPath, options.signal);
            if (!childStored) continue;
            lockSet.add(docLockKey(sourceDb, sourceCol, cid));
            target = {
              database: sourceDb,
              collection: sourceCol,
              id: cid,
              path: cPath,
              revision: childStored.revision,
              doc: childStored.value,
              schema: srcSchema,
              removals: [],
            };
            const childUpdatedAt =
              typeof childStored.value['updatedAt'] === 'string'
                ? childStored.value['updatedAt']
                : new Date().toISOString();
            for (const u of deriveUniqueTargetsForDocument(
              sourceDb,
              sourceCol,
              srcSchema,
              childStored.value,
              cid,
              childUpdatedAt
            )) {
              lockSet.add(u.lockKey);
            }
            for (const s of deriveSecondaryTargetsForDocument(
              sourceDb,
              sourceCol,
              srcSchema,
              childStored.value,
              cid,
              childUpdatedAt
            )) {
              lockSet.add(s.lockKey);
            }
            setNullTargets.set(cKey, target);
          }
          target.removals.push({
            fieldPath,
            isArray: rel?.isArray ?? false,
            parentId: current.id,
          });
        }
        continue;
      }

      // policy === 'cascade'
      for (const cid of pendingChildIds) {
        const cKey = docNodeKey(sourceDb, sourceCol, cid);
        if (toDeleteNodes.has(cKey)) continue;

        const nextDepth = current.depth + 1;
        if (nextDepth > maxCascadeDepth) {
          throw new CascadeLimitError(
            `Cascade delete exceeded maxCascadeDepth (${maxCascadeDepth}) starting from "${options.collection}/${primaryId}".`,
            {
              database: options.database,
              collection: options.collection,
              id: primaryId,
              limit: maxCascadeDepth,
              actual: nextDepth,
              kind: 'depth',
            }
          );
        }

        const nonRootDeletesSoFar = toDeleteNodes.size - uniqueRootIds.length;
        if (nonRootDeletesSoFar + 1 > maxCascadeDocs) {
          throw new CascadeLimitError(
            `Cascade delete exceeded maxCascadeDocs (${maxCascadeDocs}) starting from "${options.collection}/${primaryId}".`,
            {
              database: options.database,
              collection: options.collection,
              id: primaryId,
              limit: maxCascadeDocs,
              actual: nonRootDeletesSoFar + 1,
              kind: 'docs',
            }
          );
        }

        const childNode = await loadNode(sourceDb, sourceCol, cid, nextDepth);
        if (!childNode) continue;

        toDeleteNodes.set(cKey, childNode);
        setNullTargets.delete(cKey);
        queue.push(childNode);
      }
    }
  }

  if (restrictBlockers.length > 0) {
    const summary = restrictBlockers
      .map((b) => `${b.sourceCollection}.${b.fieldPath} (${b.childCount})`)
      .join(', ');
    throw new ReferentialIntegrityError(
      `Cannot delete "${options.collection}/${primaryId}" because dependent documents still reference it: ${summary}.`,
      {
        database: options.database,
        collection: options.collection,
        id: primaryId,
        blockedBy: restrictBlockers,
      }
    );
  }

  return {
    rootNode,
    toDeleteNodes,
    setNullTargets,
    reverseSnapshots,
    lockKeys: [...lockSet],
  };
}

/**
 * Verifies snapshot consistency under locks and builds atomic multi-file commit operations
 * for cascade deletes, `setNull` child updates, index cleanup, and reverse-reference cleanup.
 */
export async function buildDeleteBatchMutations(
  ctx: DeletePlannerContext,
  plan: PreparedDeletePlan,
  options: { expectedRevision?: string | undefined; signal?: AbortSignal | undefined }
): Promise<{ stale: true } | { stale: false; mutations: BatchDocumentMutation[] }> {
  // Re-verify root & every scanned reverse-index snapshot under locks
  const freshRoot = await ctx.provider.getDocument(plan.rootNode.path, options.signal);
  if (!freshRoot) {
    throw new NotFoundError(
      `Document "${plan.rootNode.id}" not found in "${plan.rootNode.collection}".`
    );
  }
  if (options.expectedRevision && options.expectedRevision !== freshRoot.revision) {
    throw new PreconditionFailedError('Document revision does not match If-Match.', {
      expectedRevision: options.expectedRevision,
      currentRevision: freshRoot.revision,
    });
  }
  if (freshRoot.revision !== plan.rootNode.revision) {
    return { stale: true };
  }

  for (const snap of plan.reverseSnapshots.values()) {
    const freshRev = await ctx.provider.getDocument(snap.primaryPath, options.signal);
    if ((freshRev?.revision ?? null) !== snap.primaryRevision) {
      return { stale: true };
    }
  }

  const mutations: BatchDocumentMutation[] = [];
  const secAdditions: DerivedSecondaryTarget[] = [];
  const secRemovals: DerivedSecondaryTarget[] = [];
  const reverseDeltas: ReverseReferenceDelta[] = [];
  const deletedFilePaths = new Set<string>();
  const nowIso = new Date().toISOString();

  // 1. Deleted documents + their unique markers + secondary removals + their own reverse files
  for (const node of plan.toDeleteNodes.values()) {
    if (node.path !== plan.rootNode.path) {
      const freshCascade = await ctx.provider.getDocument(node.path, options.signal);
      if (!freshCascade || freshCascade.revision !== node.revision) {
        return { stale: true };
      }
    }
    deletedFilePaths.add(node.path);
    mutations.push({
      cacheDocument: false,
      operation: {
        kind: 'delete',
        path: node.path,
        expectedRevision: node.revision,
      },
    });

    const nodeUpdatedAt =
      typeof node.doc['updatedAt'] === 'string' ? node.doc['updatedAt'] : nowIso;
    for (const uniq of deriveUniqueTargetsForDocument(
      node.database,
      node.collection,
      node.schema,
      node.doc,
      node.id,
      nodeUpdatedAt
    )) {
      if (!deletedFilePaths.has(uniq.markerPath)) {
        deletedFilePaths.add(uniq.markerPath);
        mutations.push({
          cacheDocument: false,
          operation: {
            kind: 'delete',
            path: uniq.markerPath,
            allowMissing: true,
          },
        });
      }
    }

    secRemovals.push(
      ...deriveSecondaryTargetsForDocument(
        node.database,
        node.collection,
        node.schema,
        node.doc,
        node.id,
        nodeUpdatedAt
      )
    );

    for (const revFile of node.reverseRefs.allFilePaths) {
      if (!deletedFilePaths.has(revFile)) {
        deletedFilePaths.add(revFile);
        mutations.push({
          cacheDocument: false,
          operation: {
            kind: 'delete',
            path: revFile,
            allowMissing: true,
          },
        });
      }
    }

    for (const outRef of extractDocumentRefs(
      node.database,
      node.collection,
      node.schema,
      node.doc
    )) {
      const parentKey = docNodeKey(outRef.targetDatabase, outRef.targetCollection, outRef.parentId);
      if (!plan.toDeleteNodes.has(parentKey)) {
        reverseDeltas.push({
          targetDatabase: outRef.targetDatabase,
          targetCollection: outRef.targetCollection,
          parentId: outRef.parentId,
          sourceKey: outRef.sourceKey,
          removeChildId: node.id,
        });
      }
    }
  }

  // 2. Surviving children under onDelete: 'setNull'
  for (const target of plan.setNullTargets.values()) {
    const childKey = docNodeKey(target.database, target.collection, target.id);
    if (plan.toDeleteNodes.has(childKey)) continue;

    const freshChild = await ctx.provider.getDocument(target.path, options.signal);
    if (!freshChild) continue;
    if (freshChild.revision !== target.revision) {
      return { stale: true };
    }

    let updatedFullDoc = structuredClone(freshChild.value);
    for (const rem of target.removals) {
      updatedFullDoc = setOrRemoveRefInDocument(
        updatedFullDoc,
        rem.fieldPath,
        rem.isArray,
        rem.parentId
      );
    }

    const userCandidate = { ...updatedFullDoc };
    delete userCandidate['_id'];
    delete userCandidate['createdAt'];
    delete userCandidate['updatedAt'];

    const validated = validateReplace(target.schema, userCandidate, {
      existingId: target.id,
      existingDocument: freshChild.value,
      maxDepth: ctx.limits.maxNestingDepth,
      maxBytes: ctx.limits.maxDocumentBytes,
    });
    if (!validated.valid) {
      throw new ValidationError(
        `Cannot apply onDelete "setNull" on "${target.collection}/${target.id}": resulting document fails schema validation.`,
        { issues: validated.issues }
      );
    }

    const createdAt =
      typeof freshChild.value['createdAt'] === 'string' ? freshChild.value['createdAt'] : nowIso;
    const nextDoc: Record<string, unknown> = {
      _id: target.id,
      ...validated.value,
      createdAt,
      updatedAt: nowIso,
    };

    mutations.push({
      docId: target.id,
      document: nextDoc,
      cacheDocument: true,
      operation: {
        kind: 'put',
        path: target.path,
        content: nextDoc,
        precondition: { kind: 'revision', revision: freshChild.revision },
      },
    });

    const oldUpdatedAt =
      typeof freshChild.value['updatedAt'] === 'string' ? freshChild.value['updatedAt'] : nowIso;
    const oldUniq = deriveUniqueTargetsForDocument(
      target.database,
      target.collection,
      target.schema,
      freshChild.value,
      target.id,
      oldUpdatedAt
    );
    const newUniq = deriveUniqueTargetsForDocument(
      target.database,
      target.collection,
      target.schema,
      nextDoc,
      target.id,
      nowIso
    );
    const oldUniqByPath = new Map(oldUniq.map((u) => [u.markerPath, u]));
    const newUniqByPath = new Map(newUniq.map((u) => [u.markerPath, u]));
    for (const delU of oldUniq) {
      if (!newUniqByPath.has(delU.markerPath) && !deletedFilePaths.has(delU.markerPath)) {
        deletedFilePaths.add(delU.markerPath);
        mutations.push({
          cacheDocument: false,
          operation: { kind: 'delete', path: delU.markerPath, allowMissing: true },
        });
      }
    }
    for (const addU of newUniq) {
      if (!oldUniqByPath.has(addU.markerPath)) {
        mutations.push({
          docId: addU.keyHash,
          document: { ...addU.markerPayload },
          cacheDocument: true,
          operation: {
            kind: 'put',
            path: addU.markerPath,
            content: { ...addU.markerPayload },
            precondition: { kind: 'absent' },
          },
        });
      }
    }

    const oldSec = deriveSecondaryTargetsForDocument(
      target.database,
      target.collection,
      target.schema,
      freshChild.value,
      target.id,
      oldUpdatedAt
    );
    const newSec = deriveSecondaryTargetsForDocument(
      target.database,
      target.collection,
      target.schema,
      nextDoc,
      target.id,
      nowIso
    );
    const oldSecMap = new Map(oldSec.map((s) => [`${s.index.name}:${s.keyHash}`, s]));
    const newSecMap = new Map(newSec.map((s) => [`${s.index.name}:${s.keyHash}`, s]));
    for (const s of oldSec) {
      if (!newSecMap.has(`${s.index.name}:${s.keyHash}`)) secRemovals.push(s);
    }
    for (const s of newSec) {
      if (!oldSecMap.has(`${s.index.name}:${s.keyHash}`)) secAdditions.push(s);
    }
  }

  // 3. Stage secondary & reverse-reference updates
  if (secAdditions.length > 0 || secRemovals.length > 0) {
    const secOps = await stageSecondaryIndexMutations(ctx.provider, {
      additions: secAdditions,
      removals: secRemovals,
      pageSize: ctx.secondaryBucketPageSize,
      signal: options.signal,
    });
    for (const op of secOps) {
      mutations.push({ cacheDocument: false, operation: op });
    }
  }

  if (reverseDeltas.length > 0) {
    const revOps = await stageReverseReferenceMutations(ctx.provider, reverseDeltas, {
      pageSize: ctx.reverseRefPageSize,
      signal: options.signal,
    });
    for (const op of revOps) {
      mutations.push({ cacheDocument: false, operation: op });
    }
  }

  const maxBatchOps = ctx.limits.maxBatchOps ?? 500;
  if (mutations.length > maxBatchOps) {
    throw new CascadeLimitError(
      `Atomic delete batch of ${mutations.length} file operations exceeds limit (${maxBatchOps}).`,
      {
        database: plan.rootNode.database,
        collection: plan.rootNode.collection,
        id: plan.rootNode.id,
        limit: maxBatchOps,
        actual: mutations.length,
        kind: 'batch',
      }
    );
  }

  return { stale: false, mutations };
}
