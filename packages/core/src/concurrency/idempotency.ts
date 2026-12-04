import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { DocumentResult } from '../engine.js';
import { ConflictError } from '../errors/domain-error.js';

export interface IdempotencyRecord {
  key: string;
  database: string;
  collection: string;
  docId: string;
  payloadHash: string;
  status: 'pending' | 'committed';
  commitSha?: string | undefined;
  revision?: string | undefined;
  expiresAt: number;
}

interface SerializedIdempotencySnapshot {
  version: 1;
  records: IdempotencyRecord[];
}

interface InFlightIdempotencyEntry {
  payloadHash: string;
  promise: Promise<DocumentResult>;
}

export interface IdempotencyManagerOptions {
  maxEntries?: number | undefined;
  ttlMs?: number | undefined;
  persistFilePath?: string | undefined;
  nowFn?: (() => number) | undefined;
}

function stableNormalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stableNormalize(item));
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'object' && value !== null) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const prop = (value as Record<string, unknown>)[key];
      if (prop !== undefined) {
        sorted[key] = stableNormalize(prop);
      }
    }
    return sorted;
  }
  return value;
}

export function hashIdempotencyPayload(payload: unknown): string {
  const canonical = JSON.stringify(stableNormalize(payload)) ?? 'null';
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Bounded, restart-survivable idempotency tracker preventing duplicate document creation
 * across client retry storms, network timeouts, and process restarts.
 */
export class IdempotencyManager {
  private readonly records = new Map<string, IdempotencyRecord>();
  private readonly inFlight = new Map<string, InFlightIdempotencyEntry>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly persistFilePath?: string | undefined;
  private readonly nowFn: () => number;

  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(options: IdempotencyManagerOptions = {}) {
    this.maxEntries = Math.max(16, Math.floor(options.maxEntries ?? 2_000));
    this.ttlMs = Math.max(1_000, Math.floor(options.ttlMs ?? 24 * 60 * 60_000));
    this.persistFilePath = options.persistFilePath?.trim() || undefined;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = this.loadFromDisk();
    }
    await this.loadPromise;
  }

  private async loadFromDisk(): Promise<void> {
    if (!this.persistFilePath) {
      this.loaded = true;
      return;
    }

    try {
      const raw = await readFile(this.persistFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SerializedIdempotencySnapshot>;
      if (parsed.version === 1 && Array.isArray(parsed.records)) {
        const now = this.nowFn();
        for (const rec of parsed.records) {
          if (
            rec &&
            typeof rec.key === 'string' &&
            typeof rec.docId === 'string' &&
            typeof rec.payloadHash === 'string' &&
            typeof rec.expiresAt === 'number' &&
            rec.expiresAt > now
          ) {
            this.records.set(rec.key, {
              key: rec.key,
              database: rec.database,
              collection: rec.collection,
              docId: rec.docId,
              payloadHash: rec.payloadHash,
              status: rec.status === 'committed' ? 'committed' : 'pending',
              ...(typeof rec.commitSha === 'string' ? { commitSha: rec.commitSha } : {}),
              ...(typeof rec.revision === 'string' ? { revision: rec.revision } : {}),
              expiresAt: rec.expiresAt,
            });
          }
        }
        this.pruneAndTrim();
      }
    } catch (err) {
      if ((err as { code?: string })?.code !== 'ENOENT') {
        // Ignore corrupted partial snapshots on startup rather than blocking server recovery.
      }
    } finally {
      this.loaded = true;
    }
  }

  private pruneAndTrim(): void {
    const now = this.nowFn();
    for (const [k, rec] of this.records) {
      if (rec.expiresAt <= now) {
        this.records.delete(k);
      }
    }
    while (this.records.size > this.maxEntries) {
      const oldestKey = this.records.keys().next().value;
      if (oldestKey === undefined) break;
      this.records.delete(oldestKey);
    }
  }

  private async saveSnapshot(): Promise<void> {
    if (!this.persistFilePath) return;
    const filePath = this.persistFilePath;

    this.pruneAndTrim();
    const payload: SerializedIdempotencySnapshot = {
      version: 1,
      records: Array.from(this.records.values()),
    };

    const runSave = async (): Promise<void> => {
      await mkdir(dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmpPath, JSON.stringify(payload), 'utf8');
      await rename(tmpPath, filePath);
    };

    const next = this.persistChain.then(runSave, runSave);
    this.persistChain = next.catch(() => undefined);
    await next;
  }

  public getStats(): { entries: number; maxEntries: number; inFlight: number } {
    this.pruneAndTrim();
    return {
      entries: this.records.size,
      maxEntries: this.maxEntries,
      inFlight: this.inFlight.size,
    };
  }

  public async runCreate(params: {
    idempotencyKey: string;
    database: string;
    collection: string;
    payload: unknown;
    allocateId: () => string;
    createWithId: (docId: string) => Promise<DocumentResult>;
    reconcileById: (docId: string) => Promise<DocumentResult | null>;
  }): Promise<DocumentResult> {
    await this.ensureLoaded();
    this.pruneAndTrim();

    const cacheKey = `${params.database}:${params.collection}:${params.idempotencyKey}`;
    const payloadHash = hashIdempotencyPayload(params.payload);

    const active = this.inFlight.get(cacheKey);
    if (active) {
      if (active.payloadHash !== payloadHash) {
        throw new ConflictError(
          'IDEMPOTENCY_PAYLOAD_MISMATCH: Idempotency-Key reused with a different request payload.',
          {
            idempotencyCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
            idempotencyKey: params.idempotencyKey,
          }
        );
      }
      return active.promise;
    }

    const existing = this.records.get(cacheKey);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        throw new ConflictError(
          'IDEMPOTENCY_PAYLOAD_MISMATCH: Idempotency-Key reused with a different request payload.',
          {
            idempotencyCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
            idempotencyKey: params.idempotencyKey,
          }
        );
      }

      const promise = (async (): Promise<DocumentResult> => {
        // Reconcile uncertain/prior write before re-attempting creation so timeouts/restarts never duplicate docs.
        const reconciled = await params.reconcileById(existing.docId);
        if (reconciled) {
          existing.status = 'committed';
          existing.revision = reconciled.revision;
          existing.commitSha = reconciled.commitSha;
          await this.saveSnapshot();
          return reconciled;
        }

        const created = await params.createWithId(existing.docId);
        existing.status = 'committed';
        existing.revision = created.revision;
        existing.commitSha = created.commitSha;
        await this.saveSnapshot();
        return created;
      })().finally(() => {
        this.inFlight.delete(cacheKey);
      });

      this.inFlight.set(cacheKey, { payloadHash, promise });
      return promise;
    }

    const docId = params.allocateId();
    const record: IdempotencyRecord = {
      key: cacheKey,
      database: params.database,
      collection: params.collection,
      docId,
      payloadHash,
      status: 'pending',
      expiresAt: this.nowFn() + this.ttlMs,
    };

    // Persist pending ID before issuing remote commit so crash-recovery can reconcile exact docId.
    this.records.set(cacheKey, record);
    this.pruneAndTrim();
    await this.saveSnapshot();

    const promise = (async (): Promise<DocumentResult> => {
      const created = await params.createWithId(docId);
      record.status = 'committed';
      record.revision = created.revision;
      record.commitSha = created.commitSha;
      await this.saveSnapshot();
      return created;
    })()
      .catch(async (err: unknown) => {
        // Check if write unexpectedly persisted right before timeout/connection drop.
        try {
          const maybePersisted = await params.reconcileById(docId);
          if (maybePersisted) {
            record.status = 'committed';
            record.revision = maybePersisted.revision;
            record.commitSha = maybePersisted.commitSha;
            await this.saveSnapshot();
            return maybePersisted;
          }
        } catch {
          // Retain pending record with deterministic docId so caller retries can safely reconcile later.
        }
        throw err;
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
      });

    this.inFlight.set(cacheKey, { payloadHash, promise });
    return promise;
  }
}
