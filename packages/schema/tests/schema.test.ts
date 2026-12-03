import { describe, expect, it } from 'vitest';
import {
  generateObjectId,
  Schema,
  SchemaValidationError,
  validateCreate,
  validatePatch,
  validateReplace,
} from '../src/index.js';

describe('ODM Schema and validation engine', () => {
  const userSchema = new Schema({
    name: { type: String, required: true, minLength: 2 },
    email: { type: String, required: true, match: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ },
    role: { type: String, enum: ['member', 'admin'], default: 'member' },
    age: { type: Number, min: 0, max: 150 },
    tags: [String],
    profile: {
      bio: String,
    },
  });

  it('validates creates with defaults and rejects missing required or unknown fields', () => {
    const ok = validateCreate(userSchema, {
      name: 'Ada',
      email: 'ada@example.com',
      tags: ['engineer'],
      profile: { bio: 'Mathematician' },
    });
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.value).toEqual({
        name: 'Ada',
        email: 'ada@example.com',
        role: 'member',
        tags: ['engineer'],
        profile: { bio: 'Mathematician' },
      });
    }

    const bad = validateCreate(userSchema, {
      name: 'A',
      email: 'not-an-email',
      role: 'superuser',
      extraField: 123,
    });
    expect(bad.valid).toBe(false);
    if (!bad.valid) {
      const codes = bad.issues.map((i) => i.code);
      expect(codes).toContain('min_length');
      expect(codes).toContain('pattern_mismatch');
      expect(codes).toContain('enum_mismatch');
      expect(codes).toContain('unknown_field');
    }
  });

  it('validates partial PATCH without requiring omitted fields and full PUT with required fields', () => {
    const id = generateObjectId();
    const patchOk = validatePatch(userSchema, { age: 36 }, { existingId: id });
    expect(patchOk.valid).toBe(true);

    const patchBad = validatePatch(userSchema, { age: -5 }, { existingId: id });
    expect(patchBad.valid).toBe(false);

    const putMissingRequired = validateReplace(userSchema, { age: 36 }, { existingId: id });
    expect(putMissingRequired.valid).toBe(false);
  });

  it('serializes cleanly to JSON and reconstructs via Schema.fromJSON', () => {
    const serialized = userSchema.toSerializableSchema();
    const roundTripped = Schema.fromJSON(JSON.parse(JSON.stringify(serialized)));

    const res = validateCreate(roundTripped, { name: 'Grace', email: 'grace@example.com' });
    expect(res.valid).toBe(true);
    if (res.valid) {
      expect(res.value['role']).toBe('member');
    }

    const fnDefaultSchema = new Schema({ createdTag: { type: String, default: () => 'x' } });
    expect(() => fnDefaultSchema.toSerializableSchema()).toThrow(SchemaValidationError);
  });
});
