export interface DocumentLruEntryMeta {
  id: string;
  path: string;
  revision: string;
  observedCommitSha?: string | undefined;
  storedAt: number;
  lastObservedAt: number;
}

interface InternalLruEntry extends DocumentLruEntryMeta {
  key: string;
  payload: Buffer;
  byteSize: number;
}

export interface DocumentLruStats {
  hits: number;
  misses: number;
  evictions: number;
  pressureEvictions: number;
  currentBytes: number;
  maxBytes: number;
  entryCount: number;
}

export interface DocumentLruResult {
  id: string;
  path: string;
  revision: string;
  observedCommitSha?: string | undefined;
  storedAt: number;
  lastObservedAt: number;
  value: Record<string, unknown>;
}

const FIXED_ENTRY_OVERHEAD_BYTES = 128;
const DEFAULT_MAX_ENTRY_RATIO = 0.1;

/**
 * Byte-bounded LRU cache storing serialized UTF-8 `Buffer` payloads for clean documents
 * to prevent V8 parsed-object heap amplification (3x-5x) and guarantee exact byte accounting.
 */
export class DocumentLRU {
  private readonly entries = new Map<string, InternalLruEntry>();
  private maxBytes: number;
  private readonly maxEntryRatio: number;
  private currentBytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private pressureEvictions = 0;

  constructor(maxBytes = 128 * 1024 * 1024, maxEntryRatio = DEFAULT_MAX_ENTRY_RATIO) {
    this.maxBytes = Math.max(0, Math.floor(maxBytes));
    this.maxEntryRatio = maxEntryRatio;
  }

  public get(key: string): DocumentLruResult | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }

    // Refresh MRU order.
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits++;

    return {
      id: entry.id,
      path: entry.path,
      revision: entry.revision,
      observedCommitSha: entry.observedCommitSha,
      storedAt: entry.storedAt,
      lastObservedAt: entry.lastObservedAt,
      value: JSON.parse(entry.payload.toString('utf8')) as Record<string, unknown>,
    };
  }

  public peekMeta(key: string): DocumentLruEntryMeta | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    return {
      id: entry.id,
      path: entry.path,
      revision: entry.revision,
      observedCommitSha: entry.observedCommitSha,
      storedAt: entry.storedAt,
      lastObservedAt: entry.lastObservedAt,
    };
  }

  public set(
    key: string,
    value: Record<string, unknown>,
    meta: Omit<DocumentLruEntryMeta, 'storedAt' | 'lastObservedAt'> & {
      storedAt?: number | undefined;
      lastObservedAt?: number | undefined;
    }
  ): boolean {
    if (this.maxBytes <= 0) {
      return false;
    }

    const payload = Buffer.from(JSON.stringify(value), 'utf8');
    const byteSize =
      payload.byteLength + Buffer.byteLength(key, 'utf8') + FIXED_ENTRY_OVERHEAD_BYTES;
    const maxSingleEntry = Math.floor(this.maxBytes * this.maxEntryRatio);
    if (byteSize > this.maxBytes || byteSize > maxSingleEntry) {
      // Do not allow an oversized document to evict the working set.
      return false;
    }

    const existing = this.entries.get(key);
    if (existing) {
      this.currentBytes -= existing.byteSize;
      this.entries.delete(key);
    }

    const now = Date.now();
    const entry: InternalLruEntry = {
      key,
      id: meta.id,
      path: meta.path,
      revision: meta.revision,
      observedCommitSha: meta.observedCommitSha,
      storedAt: meta.storedAt ?? now,
      lastObservedAt: meta.lastObservedAt ?? now,
      payload,
      byteSize,
    };

    this.entries.set(key, entry);
    this.currentBytes += byteSize;
    this.evictToLimit(false);
    return true;
  }

  public delete(key: string): boolean {
    const existing = this.entries.get(key);
    if (!existing) return false;
    this.entries.delete(key);
    this.currentBytes -= existing.byteSize;
    return true;
  }

  public deleteByPrefix(keyPrefix: string): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (key.startsWith(keyPrefix)) {
        this.entries.delete(key);
        this.currentBytes -= entry.byteSize;
        removed++;
      }
    }
    return removed;
  }

  public resize(newMaxBytes: number, isPressure = false): number {
    this.maxBytes = Math.max(0, Math.floor(newMaxBytes));
    return this.evictToLimit(isPressure);
  }

  /**
   * Trims cached bytes down to a target fraction (e.g. `0.5` trims 50% of current bytes) under RSS pressure.
   */
  public trimToRatio(keepRatio: number): number {
    const clamped = Math.max(0, Math.min(1, keepRatio));
    const targetBytes = Math.floor(this.currentBytes * clamped);
    let removed = 0;

    while (this.currentBytes > targetBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const entry = this.entries.get(oldestKey)!;
      this.entries.delete(oldestKey);
      this.currentBytes -= entry.byteSize;
      this.pressureEvictions++;
      this.evictions++;
      removed++;
    }
    return removed;
  }

  public clear(): void {
    this.entries.clear();
    this.currentBytes = 0;
  }

  private evictToLimit(isPressure: boolean): number {
    let removed = 0;
    while (this.currentBytes > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const entry = this.entries.get(oldestKey)!;
      this.entries.delete(oldestKey);
      this.currentBytes -= entry.byteSize;
      this.evictions++;
      if (isPressure) this.pressureEvictions++;
      removed++;
    }
    return removed;
  }

  public getStats(): DocumentLruStats {
    return {
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      pressureEvictions: this.pressureEvictions,
      currentBytes: this.currentBytes,
      maxBytes: this.maxBytes,
      entryCount: this.entries.size,
    };
  }
}
