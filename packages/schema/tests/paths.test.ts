import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  collectionPrefix,
  databaseCollectionPrefix,
  databaseDocumentPath,
  DEFAULT_DATABASE_NAME,
  documentPath,
  generateObjectId,
  parseDatabaseDocumentPath,
  parseDocumentPath,
  SchemaValidationError,
  sha256Hex,
  validateCollectionName,
  validateDatabaseName,
} from '../src/index.js';

describe('path derivation and collection validation', () => {
  it('matches node:crypto sha256 digests bit-for-bit', () => {
    const samples = ['', '674d9b20a3f92c8b71000001', 'abc', 'a'.repeat(128)];
    for (const sample of samples) {
      const expected = createHash('sha256').update(sample).digest('hex');
      expect(sha256Hex(sample)).toBe(expected);
    }
  });

  it('derives deterministic 1x2 (default) and 2x2 paths and parses them back', () => {
    const id = '674d9b20a3f92c8b71000001';
    const digest = createHash('sha256').update(id).digest('hex');

    const path1x2 = documentPath('users', id);
    expect(path1x2).toBe(`collections/users/${digest.slice(0, 2)}/${id}.json`);
    expect(parseDocumentPath(path1x2, 'sha256-prefix-1x2')).toEqual({ collection: 'users', id });

    const path2x2 = documentPath('users', id, 'sha256-prefix-2x2');
    expect(path2x2).toBe(
      `collections/users/${digest.slice(0, 2)}/${digest.slice(2, 4)}/${id}.json`
    );
    expect(parseDocumentPath(path2x2, 'sha256-prefix-2x2')).toEqual({ collection: 'users', id });
    expect(parseDocumentPath(`collections/users/ff/${id}.json`, 'sha256-prefix-1x2')).toBeNull();
  });

  it('rejects traversal and reserved collection names', () => {
    const badNames = ['../secret', 'Users', 'users/sub', '.gitdb', 'collections', 'admin', ''];
    for (const bad of badNames) {
      expect(() => validateCollectionName(bad)).toThrow(SchemaValidationError);
      expect(() => collectionPrefix(bad)).toThrow(SchemaValidationError);
    }
  });

  it('distributes sequential ObjectIds across multiple hash buckets', () => {
    const buckets = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = generateObjectId();
      const p = documentPath('events', id);
      const segment = p.split('/')[2]!;
      buckets.add(segment);
    }
    expect(buckets.size).toBeGreaterThan(50);
  });

  it('derives and parses database-scoped paths and legacy default paths safely', () => {
    const id = '674d9b20a3f92c8b71000001';
    const digest = createHash('sha256').update(id).digest('hex');

    expect(databaseCollectionPrefix('app_prod', 'users')).toBe(
      'databases/app_prod/collections/users'
    );

    const dbPath1x2 = databaseDocumentPath('app_prod', 'users', id);
    expect(dbPath1x2).toBe(`databases/app_prod/collections/users/${digest.slice(0, 2)}/${id}.json`);
    expect(parseDatabaseDocumentPath(dbPath1x2, 'sha256-prefix-1x2')).toEqual({
      database: 'app_prod',
      collection: 'users',
      id,
    });

    const dbPath2x2 = databaseDocumentPath('app_prod', 'users', id, 'sha256-prefix-2x2');
    expect(dbPath2x2).toBe(
      `databases/app_prod/collections/users/${digest.slice(0, 2)}/${digest.slice(2, 4)}/${id}.json`
    );
    expect(parseDatabaseDocumentPath(dbPath2x2, 'sha256-prefix-2x2')).toEqual({
      database: 'app_prod',
      collection: 'users',
      id,
    });

    // Legacy root path resolves cleanly to default DB when enabled and rejects when disabled
    const legacyPath = databaseDocumentPath(
      DEFAULT_DATABASE_NAME,
      'users',
      id,
      'sha256-prefix-1x2',
      {
        legacyRoot: true,
      }
    );
    expect(legacyPath).toBe(`collections/users/${digest.slice(0, 2)}/${id}.json`);
    expect(parseDatabaseDocumentPath(legacyPath, 'sha256-prefix-1x2')).toEqual({
      database: 'default',
      collection: 'users',
      id,
    });
    expect(
      parseDatabaseDocumentPath(legacyPath, 'sha256-prefix-1x2', { allowLegacyDefaultRoot: false })
    ).toBeNull();

    // Bad database names & traversal rejection
    for (const badDb of ['../evil', 'AdminDB', 'admin', 'local', 'config', 'gitdb', 'a/b', '']) {
      expect(() => validateDatabaseName(badDb)).toThrow(SchemaValidationError);
    }
    expect(
      parseDatabaseDocumentPath(
        `databases/admin/collections/users/${digest.slice(0, 2)}/${id}.json`
      )
    ).toBeNull();
  });
});
