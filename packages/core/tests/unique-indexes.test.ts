import { Schema, uniqueIndexMarkerPath, uniqueIndexPrefix, validateIndexName } from '@gitdb/schema';
import { describe, expect, it } from 'vitest';
import { canonicalIndexKey, deriveUniqueTargetsForDocument } from '../src/indexes/unique-keys.js';

describe('Unique Index Key Hashing & Path Derivation (US-025)', () => {
  it('differentiates JS types (1 vs "1") and supports caseInsensitive folding and sparse omissions', () => {
    const schema = new Schema({
      code: { type: 'string', unique: true },
      email: { type: 'string', unique: true, caseInsensitive: true },
      phone: { type: 'string', unique: true, sparse: true },
      tenantId: { type: 'string' },
      slug: { type: 'string' },
      profile: {
        handle: { type: 'string', unique: true, sparse: true },
      },
    }).index({ tenantId: 1, slug: 1 }, { unique: true, name: 'tenant_slug' });

    const emailIdx = schema.indexes.find((i) => i.name === 'email_1')!;
    const phoneIdx = schema.indexes.find((i) => i.name === 'phone_1')!;
    const compoundIdx = schema.indexes.find((i) => i.name === 'tenant_slug')!;
    const dotIdx = schema.indexes.find((i) => i.name === 'profile_handle_1')!;

    // Type distinction: number 1 vs string "1"
    const numKey = canonicalIndexKey(
      { code: 1 },
      { name: 'code', fields: { code: 1 }, unique: true, sparse: false, caseInsensitive: false }
    );
    const strKey = canonicalIndexKey(
      { code: '1' },
      { name: 'code', fields: { code: 1 }, unique: true, sparse: false, caseInsensitive: false }
    );
    expect(numKey).not.toBeNull();
    expect(strKey).not.toBeNull();
    expect(numKey!.keyHash).not.toBe(strKey!.keyHash);

    // Case-insensitive string folding
    const upperEmail = canonicalIndexKey({ email: 'Alice@Example.COM' }, emailIdx);
    const lowerEmail = canonicalIndexKey({ email: 'alice@example.com' }, emailIdx);
    expect(upperEmail!.keyHash).toBe(lowerEmail!.keyHash);

    // Sparse omission skips undefined and null
    expect(canonicalIndexKey({ email: 'a@b.com' }, phoneIdx)).toBeNull();
    expect(canonicalIndexKey({ email: 'a@b.com', phone: null }, phoneIdx)).toBeNull();
    expect(canonicalIndexKey({ email: 'a@b.com', phone: '+15551234' }, phoneIdx)).not.toBeNull();

    // Non-sparse null still hashes deterministically
    const nullCompoundA = canonicalIndexKey({ tenantId: 't1', slug: null }, compoundIdx);
    const nullCompoundB = canonicalIndexKey({ tenantId: 't1' }, compoundIdx);
    expect(nullCompoundA!.keyHash).toBe(nullCompoundB!.keyHash);

    // Nested dot path extraction
    const dotHit = canonicalIndexKey({ profile: { handle: 'alice_dev' } }, dotIdx);
    expect(dotHit).not.toBeNull();
  });

  it('derives shard-prefixed marker paths cleanly and rejects unsafe index names or hashes', () => {
    expect(validateIndexName('tenant_slug-v1')).toBe('tenant_slug-v1');
    expect(() => validateIndexName('../escape')).toThrow();
    expect(() => validateIndexName('Upper_Case')).toThrow();

    const prefix = uniqueIndexPrefix('app_db', 'users', 'email');
    expect(prefix).toBe('.gitdb/databases/app_db/indexes/users/uniq_email');

    const schema = new Schema({
      email: { type: 'string', unique: true, caseInsensitive: true },
      phone: { type: 'string', unique: true, sparse: true },
    });

    const targets = deriveUniqueTargetsForDocument(
      'app_db',
      'users',
      schema,
      { email: 'Alice@Test.com' },
      '65f123456789abcdef012345',
      '2026-01-01T00:00:00.000Z'
    );
    expect(targets).toHaveLength(1);
    const target = targets[0]!;
    expect(target.markerPath).toBe(
      uniqueIndexMarkerPath('app_db', 'users', 'email_1', target.keyHash)
    );
    expect(target.markerPath).toMatch(
      /^\.gitdb\/databases\/app_db\/indexes\/users\/uniq_email_1\/[0-9a-f]{2}\/[0-9a-f]{64}\.json$/
    );
    expect(target.lockKey).toBe(`uniq:app_db:users:email_1:${target.keyHash}`);

    expect(() => uniqueIndexMarkerPath('app_db', 'users', 'email', 'not-a-sha256')).toThrow();
  });
});
