import type { DocumentCachePort } from '../engine.js';
import type { StoredDocument } from '../storage/provider.js';
import type { CacheFreshnessPolicy } from '../storage/repo-files.js';
import type { DocumentLRU } from './document-lru.js';

export interface ScopedCacheOptions {
  lru: DocumentLRU;
  scopeKey: string; // e.g. `${owner}/${repo}:${branch}`
  freshnessPolicy: CacheFreshnessPolicy;
  ttlMs: number;
  nowFn?: (() => number) | undefined;
}

/**
 * Scope-isolated clean-document cache enforcing freshness policies (`bounded-ttl`,
 * `manual-refresh`, `verify-head`) and repository/branch key isolation.
 */
export class ScopedDocumentCache implements DocumentCachePort {
  private readonly lru: DocumentLRU;
  private scopeKey: string;
  private freshnessPolicy: CacheFreshnessPolicy;
  private ttlMs: number;
  private readonly nowFn: () => number;

  constructor(options: ScopedCacheOptions) {
    this.lru = options.lru;
    this.scopeKey = options.scopeKey;
    this.freshnessPolicy = options.freshnessPolicy;
    this.ttlMs = options.ttlMs;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public setScope(scopeKey: string): void {
    this.scopeKey = scopeKey;
  }

  public updatePolicy(freshnessPolicy: CacheFreshnessPolicy, ttlMs: number): void {
    this.freshnessPolicy = freshnessPolicy;
    this.ttlMs = Math.max(0, ttlMs);
  }

  private fullKey(path: string): string {
    return `${this.scopeKey}:${path}`;
  }

  public get(path: string, bypassCache = false): StoredDocument | null | undefined {
    if (bypassCache || this.freshnessPolicy === 'verify-head') {
      return undefined;
    }

    return this.peekForHeadVerification(path);
  }

  /**
   * Returns a cached entry while still honoring TTL expiry, allowing `verify-head` callers
   * to validate `observedCommitSha` against remote HEAD before serving cached data.
   */
  public peekForHeadVerification(path: string): StoredDocument | undefined {
    const key = this.fullKey(path);
    const meta = this.lru.peekMeta(key);
    if (!meta) {
      return undefined;
    }

    if (this.freshnessPolicy === 'bounded-ttl' && this.ttlMs > 0) {
      if (this.nowFn() - meta.storedAt > this.ttlMs) {
        this.lru.delete(key);
        return undefined;
      }
    }

    const hit = this.lru.get(key);
    if (!hit) return undefined;

    return {
      id: hit.id,
      path: hit.path,
      revision: hit.revision,
      observedCommitSha: hit.observedCommitSha,
      value: hit.value,
    };
  }

  public set(doc: StoredDocument): void {
    const now = this.nowFn();
    this.lru.set(this.fullKey(doc.path), doc.value, {
      id: doc.id,
      path: doc.path,
      revision: doc.revision,
      observedCommitSha: doc.observedCommitSha,
      storedAt: now,
      lastObservedAt: now,
    });
  }

  public invalidate(path: string): void {
    this.lru.delete(this.fullKey(path));
  }

  public invalidateScope(): number {
    return this.lru.deleteByPrefix(`${this.scopeKey}:`);
  }

  public peekRevision(path: string): string | undefined {
    const meta = this.lru.peekMeta(this.fullKey(path));
    if (!meta) return undefined;
    if (
      this.freshnessPolicy === 'bounded-ttl' &&
      this.ttlMs > 0 &&
      this.nowFn() - meta.storedAt > this.ttlMs
    ) {
      return undefined;
    }
    return meta.revision;
  }
}
