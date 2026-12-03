import { describe, expect, it } from 'vitest';
import {
  assertImmutableId,
  assertValidObjectId,
  generateObjectId,
  isValidObjectId,
  OBJECT_ID_REGEX,
  SchemaValidationError,
} from '../src/index.js';

describe('ObjectId generation and validation', () => {
  it('generates unique 24-char lowercase hex ObjectIds', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const id = generateObjectId();
      expect(OBJECT_ID_REGEX.test(id)).toBe(true);
      expect(isValidObjectId(id)).toBe(true);
      ids.add(id);
    }
    expect(ids.size).toBe(100);
  });

  it('rejects malformed, uppercase, and traversal ObjectIds', () => {
    const invalid = [
      '',
      '674D9B20A3F92C8B71000001',
      '674d9b20a3f92c8b7100000',
      '674d9b20a3f92c8b71000001a',
      '../etc/passwd00000000000',
      '674d9b20a3f92c8b7100000g',
      '674d9b20a3f92c8b71000\x0001',
      12345,
      null,
    ];
    for (const candidate of invalid) {
      expect(isValidObjectId(candidate)).toBe(false);
      expect(() => assertValidObjectId(candidate)).toThrow(SchemaValidationError);
    }
  });

  it('enforces _id immutability on updates', () => {
    const id = generateObjectId();
    expect(() => assertImmutableId(id, { name: 'Updated' })).not.toThrow();
    expect(() => assertImmutableId(id, { _id: id, name: 'Same' })).not.toThrow();
    expect(() => assertImmutableId(id, { _id: generateObjectId(), name: 'Hijack' })).toThrow(
      SchemaValidationError
    );
  });
});
