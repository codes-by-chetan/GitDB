import {
  ForbiddenError,
  UnauthorizedError,
  ValidationError,
  type RepoApiKeyRecord,
} from '@gitdb/core';
import { validateCollectionName, validateDatabaseName } from '@gitdb/schema';
import { generateApiKey, verifyApiKeyHash } from './crypto.js';

export type ApiKeyScope =
  'documents:read' | 'documents:write' | 'documents:delete' | 'collections:read' | 'schemas:write';

export const ALL_API_KEY_SCOPES: readonly ApiKeyScope[] = [
  'documents:read',
  'documents:write',
  'documents:delete',
  'collections:read',
  'schemas:write',
];

export interface PublicApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  databases?: string[] | undefined;
  collections?: string[] | undefined;
  createdAt: string;
  revokedAt?: string | undefined;
  expiresAt?: string | undefined;
}

export interface CreateApiKeyInput {
  name: string;
  scopes: ApiKeyScope[];
  databases?: string[] | undefined;
  collections?: string[] | undefined;
  expiresAt?: string | undefined;
}

/**
 * Manages scoped GitDB application API keys hydrated from `.gitdb/auth.json`.
 */
export class ApiKeyService {
  private readonly keysById = new Map<string, RepoApiKeyRecord>();

  public hydrate(records: readonly RepoApiKeyRecord[]): void {
    this.keysById.clear();
    for (const rec of records) {
      this.keysById.set(rec.id, { ...rec });
    }
  }

  public exportRecords(): RepoApiKeyRecord[] {
    return Array.from(this.keysById.values()).map((r) => ({ ...r }));
  }

  public listSummaries(): PublicApiKeySummary[] {
    return Array.from(this.keysById.values()).map((rec) => ({
      id: rec.id,
      name: rec.name,
      prefix: rec.prefix,
      scopes: [...rec.scopes],
      ...(rec.databases ? { databases: [...rec.databases] } : {}),
      ...(rec.collections ? { collections: [...rec.collections] } : {}),
      createdAt: rec.createdAt,
      ...(rec.revokedAt ? { revokedAt: rec.revokedAt } : {}),
      ...(rec.expiresAt ? { expiresAt: rec.expiresAt } : {}),
    }));
  }

  public createKey(input: CreateApiKeyInput): { record: RepoApiKeyRecord; plaintextKey: string } {
    const cleanName = input.name.trim();
    if (!cleanName) {
      throw new ValidationError('API key name is required.');
    }
    if (input.scopes.length === 0) {
      throw new ValidationError('At least one API key scope is required.');
    }
    for (const s of input.scopes) {
      if (!ALL_API_KEY_SCOPES.includes(s)) {
        throw new ValidationError(`Unsupported API key scope "${s}".`);
      }
    }
    const cleanDatabases = input.databases?.map((d) => validateDatabaseName(d));
    const cleanCollections = input.collections?.map((c) => validateCollectionName(c));

    const generated = generateApiKey();
    const record: RepoApiKeyRecord = {
      id: generated.id,
      name: cleanName,
      prefix: generated.prefix,
      hash: generated.hash,
      scopes: [...new Set(input.scopes)],
      ...(cleanDatabases && cleanDatabases.length > 0
        ? { databases: [...new Set(cleanDatabases)] }
        : {}),
      ...(cleanCollections && cleanCollections.length > 0
        ? { collections: [...new Set(cleanCollections)] }
        : {}),
      createdAt: new Date().toISOString(),
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    };

    this.keysById.set(record.id, record);
    return { record, plaintextKey: generated.plaintextKey };
  }

  public rotateKey(id: string): { record: RepoApiKeyRecord; plaintextKey: string } {
    const existing = this.keysById.get(id);
    if (!existing) {
      throw new ValidationError(`API key "${id}" was not found.`);
    }

    // Revoke old record and issue fresh key with identical scopes/collections.
    existing.revokedAt = new Date().toISOString();
    return this.createKey({
      name: existing.name,
      scopes: existing.scopes as ApiKeyScope[],
      databases: existing.databases,
      collections: existing.collections,
      expiresAt: existing.expiresAt,
    });
  }

  public revokeKey(id: string): RepoApiKeyRecord {
    const existing = this.keysById.get(id);
    if (!existing) {
      throw new ValidationError(`API key "${id}" was not found.`);
    }
    if (!existing.revokedAt) {
      existing.revokedAt = new Date().toISOString();
    }
    return existing;
  }

  public authenticate(
    rawKey: string | undefined,
    requiredScope: ApiKeyScope,
    collection?: string,
    database?: string
  ): RepoApiKeyRecord {
    if (!rawKey) {
      throw new UnauthorizedError('API key is required.');
    }

    const match = /^gdb_live_([0-9a-f]{12})_[A-Za-z0-9_-]+$/.exec(rawKey.trim());
    if (!match) {
      throw new UnauthorizedError('Invalid API key format.');
    }

    const keyId = match[1]!;
    const record = this.keysById.get(keyId);
    if (!record || !verifyApiKeyHash(rawKey.trim(), record.hash)) {
      throw new UnauthorizedError('Invalid API key.');
    }

    if (record.revokedAt) {
      throw new UnauthorizedError('API key has been revoked.');
    }

    if (record.expiresAt && Date.parse(record.expiresAt) <= Date.now()) {
      throw new UnauthorizedError('API key has expired.');
    }

    if (!record.scopes.includes(requiredScope)) {
      throw new ForbiddenError(`API key lacks required scope "${requiredScope}".`);
    }

    if (
      database &&
      record.databases &&
      record.databases.length > 0 &&
      !record.databases.includes(database)
    ) {
      throw new ForbiddenError(`API key is not authorized for database "${database}".`);
    }

    if (
      collection &&
      record.collections &&
      record.collections.length > 0 &&
      !record.collections.includes(collection)
    ) {
      throw new ForbiddenError(`API key is not authorized for collection "${collection}".`);
    }

    return record;
  }
}
