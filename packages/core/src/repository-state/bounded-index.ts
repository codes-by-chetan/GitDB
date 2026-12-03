export interface BoundedMetadataStats {
  bytes: number;
  maxBytes: number;
  entries: number;
  evictions: number;
}

interface DigestEntry {
  digest: Uint8Array;
  isHex: boolean;
  byteSize: number;
}

const FIXED_ENTRY_OVERHEAD_BYTES = 80;
const HEX_SHA_REGEX = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;

function encodeDigest(sha: string): { digest: Uint8Array; isHex: boolean } {
  if (HEX_SHA_REGEX.test(sha)) {
    return {
      digest: Buffer.from(sha, 'hex'),
      isHex: true,
    };
  }
  return {
    digest: Buffer.from(sha, 'utf8'),
    isHex: false,
  };
}

function decodeDigest(entry: DigestEntry): string {
  const buf = Buffer.from(entry.digest.buffer, entry.digest.byteOffset, entry.digest.byteLength);
  return entry.isHex ? buf.toString('hex') : buf.toString('utf8');
}

/**
 * Byte-bounded LRU metadata store mapping repository paths to compact 20-byte/32-byte binary
 * SHA digests (avoiding 40/64-char JS string allocation overhead at 10k-100k+ entry scale).
 */
export class BoundedMetadataIndex {
  private readonly map = new Map<string, DigestEntry>();
  private maxBytes: number;
  private currentBytes = 0;
  private evictions = 0;

  constructor(maxBytes = 8 * 1024 * 1024) {
    this.maxBytes = Math.max(0, Math.floor(maxBytes));
  }

  public getSha(path: string): string | undefined {
    const entry = this.map.get(path);
    if (!entry) return undefined;
    // Refresh MRU position.
    this.map.delete(path);
    this.map.set(path, entry);
    return decodeDigest(entry);
  }

  public peekSha(path: string): string | undefined {
    const entry = this.map.get(path);
    if (!entry) return undefined;
    return decodeDigest(entry);
  }

  public setSha(path: string, hexSha: string): boolean {
    const encoded = encodeDigest(hexSha);
    const entryBytes =
      FIXED_ENTRY_OVERHEAD_BYTES + Buffer.byteLength(path, 'utf8') + encoded.digest.byteLength;

    const existing = this.map.get(path);
    if (existing) {
      this.currentBytes -= existing.byteSize;
      this.map.delete(path);
    }

    if (entryBytes > this.maxBytes) {
      return false;
    }

    while (this.currentBytes + entryBytes > this.maxBytes && this.map.size > 0) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.currentBytes -= oldest.byteSize;
      this.evictions++;
    }

    this.map.set(path, {
      digest: encoded.digest,
      isHex: encoded.isHex,
      byteSize: entryBytes,
    });
    this.currentBytes += entryBytes;
    return true;
  }

  public delete(path: string): boolean {
    const existing = this.map.get(path);
    if (!existing) return false;
    this.map.delete(path);
    this.currentBytes -= existing.byteSize;
    return true;
  }

  public deletePrefix(prefix: string): number {
    const clean = prefix.replace(/^\/+|\/+$/g, '');
    if (!clean) {
      const count = this.map.size;
      this.clear();
      return count;
    }
    const dirPrefix = `${clean}/`;
    let removed = 0;
    for (const [key, entry] of this.map.entries()) {
      if (key === clean || key.startsWith(dirPrefix)) {
        this.map.delete(key);
        this.currentBytes -= entry.byteSize;
        removed++;
      }
    }
    return removed;
  }

  public keysWithPrefix(prefix: string): string[] {
    const clean = prefix.replace(/^\/+|\/+$/g, '');
    if (!clean) {
      return Array.from(this.map.keys());
    }
    const dirPrefix = `${clean}/`;
    const matched: string[] = [];
    for (const key of this.map.keys()) {
      if (key === clean || key.startsWith(dirPrefix)) {
        matched.push(key);
      }
    }
    return matched;
  }

  public clear(): void {
    this.map.clear();
    this.currentBytes = 0;
  }

  public resize(maxBytes: number): number {
    this.maxBytes = Math.max(0, Math.floor(maxBytes));
    let evictedNow = 0;
    while (this.currentBytes > this.maxBytes && this.map.size > 0) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.currentBytes -= oldest.byteSize;
      this.evictions++;
      evictedNow++;
    }
    return evictedNow;
  }

  public trimToRatio(ratio: number): number {
    const clamped = Math.max(0, Math.min(1, ratio));
    const targetBytes = Math.floor(this.maxBytes * clamped);
    let evictedNow = 0;
    while (this.currentBytes > targetBytes && this.map.size > 0) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.currentBytes -= oldest.byteSize;
      this.evictions++;
      evictedNow++;
    }
    return evictedNow;
  }

  public getStats(): BoundedMetadataStats {
    return {
      bytes: this.currentBytes,
      maxBytes: this.maxBytes,
      entries: this.map.size,
      evictions: this.evictions,
    };
  }
}
