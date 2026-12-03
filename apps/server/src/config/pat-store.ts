import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RepoEncryptedSecretsFile } from '@gitdb/core';
import { decryptJson, encryptJson } from '../auth/crypto.js';

export type PatSource = 'none' | 'env' | 'host-disk' | 'runtime-memory';

const HOST_PAT_AAD = 'gitdb:host-pat:v1';
const HOST_PAT_FILENAME = 'host-pat.enc.json';

export interface PatStoreOptions {
  envPat?: string | undefined;
  dataDir?: string | undefined;
  encryptionKey?: Buffer | undefined;
}

interface StoredHostPatPayload {
  pat: string;
  updatedAt: string;
}

/**
 * Masks any token/secret string so only the last 4 characters are shown in UI/diagnostics.
 */
export function maskToken(token: string | undefined): string | null {
  if (!token || token.length === 0) return null;
  if (token.length <= 8) {
    return '****';
  }
  const suffix = token.slice(-4);
  if (token.startsWith('github_pat_')) {
    return `github_pat_...${suffix}`;
  }
  if (token.startsWith('ghp_')) {
    return `ghp_...${suffix}`;
  }
  return `***...${suffix}`;
}

/**
 * Resolves and holds the GitHub PAT across environment variables, optional encrypted
 * host disk (`GITDB_DATA_DIR`), and process memory for ephemeral deployments.
 */
export class PatStore {
  private readonly envPat?: string | undefined;
  private readonly dataDir?: string | undefined;
  private encryptionKey?: Buffer | undefined;
  private runtimePat?: string | undefined;
  private source: PatSource = 'none';

  constructor(options: PatStoreOptions = {}) {
    this.envPat = options.envPat?.trim() || undefined;
    this.dataDir = options.dataDir?.trim() || undefined;
    this.encryptionKey = options.encryptionKey;

    if (this.envPat) {
      this.runtimePat = this.envPat;
      this.source = 'env';
    }
  }

  public setEncryptionKey(key: Buffer | undefined): void {
    this.encryptionKey = key;
  }

  public async initializeFromHostCache(): Promise<void> {
    if (this.envPat) {
      this.runtimePat = this.envPat;
      this.source = 'env';
      return;
    }

    if (!this.dataDir || !this.encryptionKey) {
      return;
    }

    const filePath = join(this.dataDir, HOST_PAT_FILENAME);
    try {
      const raw = await readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as RepoEncryptedSecretsFile;
      const decrypted = decryptJson<StoredHostPatPayload>(parsed, this.encryptionKey, HOST_PAT_AAD);
      if (decrypted.pat && decrypted.pat.trim().length > 0) {
        this.runtimePat = decrypted.pat.trim();
        this.source = 'host-disk';
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return;
      }
      throw err;
    }
  }

  public async setRuntimePat(pat: string): Promise<{ persistedToHostDisk: boolean }> {
    const clean = pat.trim();
    this.runtimePat = clean;

    if (this.dataDir && this.encryptionKey) {
      await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
      const encrypted = encryptJson(
        { pat: clean, updatedAt: new Date().toISOString() } satisfies StoredHostPatPayload,
        this.encryptionKey,
        HOST_PAT_AAD
      );
      const targetPath = join(this.dataDir, HOST_PAT_FILENAME);
      const tempPath = join(this.dataDir, `.host-pat.${Date.now()}.tmp`);
      await writeFile(tempPath, JSON.stringify(encrypted, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
      await rename(tempPath, targetPath);
      this.source = 'host-disk';
      return { persistedToHostDisk: true };
    }

    this.source = 'runtime-memory';
    return { persistedToHostDisk: false };
  }

  public async clearRuntimePat(): Promise<void> {
    this.runtimePat = this.envPat;
    this.source = this.envPat ? 'env' : 'none';
    if (!this.envPat && this.dataDir) {
      await rm(join(this.dataDir, HOST_PAT_FILENAME), { force: true });
    }
  }

  public getPat(): string | undefined {
    return this.runtimePat;
  }

  public hasPat(): boolean {
    return Boolean(this.runtimePat);
  }

  public isEnvLocked(): boolean {
    return Boolean(this.envPat);
  }

  public getSource(): PatSource {
    return this.source;
  }

  public getMaskedPat(): string | null {
    return maskToken(this.runtimePat);
  }
}
