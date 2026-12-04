import { ValidationError } from '../errors/domain-error.js';
import type { CommitBatchOperation } from './provider.js';

export const DEFAULT_MAX_BATCH_OPS = 100;
export const DEFAULT_MAX_BATCH_BYTES = 8 * 1024 * 1024; // 8 MiB

export interface NormalizedBatchOperation {
  kind: 'put' | 'delete';
  path: string;
  serializedContent?: string | undefined;
  preconditionKind: 'absent' | 'revision' | 'any';
  expectedRevision?: string | undefined;
  allowMissing?: boolean | undefined;
}

export function normalizeSafeBatchPath(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/^\/+/, '');
  if (
    !cleaned ||
    cleaned.includes('\\') ||
    cleaned.includes('\0') ||
    cleaned.endsWith('/') ||
    cleaned.split('/').some((seg) => !seg || seg === '.' || seg === '..')
  ) {
    throw new ValidationError(`Unsafe or invalid batch repository path: "${rawPath}".`);
  }
  return cleaned;
}

export function serializeBatchContent(content: string | Record<string, unknown>): string {
  if (typeof content === 'string') {
    return content;
  }
  return JSON.stringify(content, null, 2) + '\n';
}

/**
 * Validates and normalizes an array of batch mutations against duplicate paths, traversal,
 * operation counts, and total UTF-8 byte limits before dispatching to a `StorageProvider`.
 */
export function validateBatchOperations(
  operations: readonly CommitBatchOperation[],
  limits: { maxBatchOps?: number | undefined; maxBatchBytes?: number | undefined } = {}
): NormalizedBatchOperation[] {
  const maxOps = Math.max(1, limits.maxBatchOps ?? DEFAULT_MAX_BATCH_OPS);
  const maxBytes = Math.max(1024, limits.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES);

  if (operations.length === 0) {
    throw new ValidationError('Batch commit must include at least one operation.');
  }
  if (operations.length > maxOps) {
    throw new ValidationError(
      `Batch commit exceeds maximum allowed operations (${operations.length} > ${maxOps}).`
    );
  }

  const seenPaths = new Set<string>();
  const normalized: NormalizedBatchOperation[] = [];
  let totalBytes = 0;

  for (const op of operations) {
    const path = normalizeSafeBatchPath(op.path);
    if (seenPaths.has(path)) {
      throw new ValidationError(`Duplicate path "${path}" inside a single atomic batch commit.`);
    }
    seenPaths.add(path);

    if (op.kind === 'put') {
      const serializedContent = serializeBatchContent(op.content);
      totalBytes += Buffer.byteLength(serializedContent, 'utf8');
      if (totalBytes > maxBytes) {
        throw new ValidationError(
          `Batch commit payload exceeds memory safety limit (${maxBytes} bytes).`
        );
      }

      if (op.precondition.kind === 'revision') {
        const rev = op.precondition.revision.trim();
        if (!rev) {
          throw new ValidationError(`Batch put operation for "${path}" requires a revision SHA.`);
        }
        normalized.push({
          kind: 'put',
          path,
          serializedContent,
          preconditionKind: 'revision',
          expectedRevision: rev,
        });
      } else {
        normalized.push({
          kind: 'put',
          path,
          serializedContent,
          preconditionKind: op.precondition.kind,
        });
      }
    } else {
      const rev = op.expectedRevision?.trim();
      normalized.push({
        kind: 'delete',
        path,
        preconditionKind: rev ? 'revision' : 'any',
        ...(rev ? { expectedRevision: rev } : {}),
        allowMissing: Boolean(op.allowMissing),
      });
    }
  }

  return normalized;
}
