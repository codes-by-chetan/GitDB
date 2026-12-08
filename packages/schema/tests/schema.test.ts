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

  it('supports Schema v2 transforms, built-in formats, integer, minItems, nullable, additionalProperties, immutability, and cross-field rules', () => {
    const profileSchema = new Schema(
      {
        email: {
          type: String,
          required: true,
          trim: true,
          lowercase: true,
          format: 'email',
          immutable: true,
        },
        code: { type: String, trim: true, uppercase: true, minLength: 4 },
        website: { type: String, format: 'url', nullable: true },
        orgId: { type: String, format: 'objectid' },
        externalUuid: { type: String, format: 'uuid' },
        joinedDate: { type: String, format: 'iso-date' },
        score: { type: Number, integer: true, min: 0 },
        tags: {
          type: Array,
          items: { type: String, trim: true, lowercase: true },
          minItems: 1,
          maxItems: 3,
        },
        startAt: { type: 'date' },
        endAt: { type: 'date' },
        phone: { type: String },
        backupEmail: { type: String, format: 'email' },
        meta: {
          type: Object,
          additionalProperties: true,
          properties: {
            source: { type: String, immutable: true },
          },
        },
      },
      {
        strict: 'throw',
        rules: [
          { kind: 'atLeastOneOf', fields: ['phone', 'backupEmail'] },
          { kind: 'compareFields', left: 'endAt', operator: 'gte', right: 'startAt' },
        ],
      }
    );

    const serialized = profileSchema.toSerializableSchema();
    expect(serialized.version).toBe(2);
    const rehydrated = Schema.fromJSON(JSON.parse(JSON.stringify(serialized)));

    const objId = generateObjectId();
    const ok = validateCreate(rehydrated, {
      email: '  ADA@Example.COM  ',
      code: ' ab12 ',
      website: null,
      orgId: objId,
      externalUuid: '550e8400-e29b-41d4-a716-446655440000',
      joinedDate: '2026-01-15T10:20:30Z',
      score: 10,
      tags: [' Alpha ', 'Beta'],
      startAt: '2026-01-01T00:00:00Z',
      endAt: '2026-01-02T00:00:00Z',
      phone: '+15551234',
      meta: { source: 'web', extraNote: 'allowed by additionalProperties' },
    });
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.value['email']).toBe('ada@example.com');
      expect(ok.value['code']).toBe('AB12');
      expect(ok.value['website']).toBeNull();
      expect(ok.value['tags']).toEqual(['alpha', 'beta']);
      expect((ok.value['meta'] as Record<string, unknown>)['extraNote']).toBe(
        'allowed by additionalProperties'
      );
    }

    // Invalid format, float on integer, empty tags, and cross-field violations
    const bad = validateCreate(rehydrated, {
      email: 'bad-email',
      code: 'A',
      website: 'ftp://example.com',
      orgId: 'not-objectid',
      externalUuid: 'not-uuid',
      joinedDate: 'not-a-date',
      score: 3.14,
      tags: [],
      startAt: '2026-02-10T00:00:00Z',
      endAt: '2026-02-01T00:00:00Z',
    });
    expect(bad.valid).toBe(false);
    if (!bad.valid) {
      const codes = bad.issues.map((i) => i.code);
      expect(codes).toContain('invalid_format');
      expect(codes).toContain('min_length');
      expect(codes).toContain('not_integer');
      expect(codes).toContain('min_items');
      expect(codes).toContain('cross_field_rule');
    }

    // Immutable checks on PATCH and PUT
    const existingDoc = { ...(ok.valid ? ok.value : {}), _id: objId };
    const sameEmailPatch = validatePatch(
      rehydrated,
      { email: '  ada@example.com ', score: 15 },
      { existingId: objId, existingDocument: existingDoc }
    );
    expect(sameEmailPatch.valid).toBe(true);

    const modifiedEmailPatch = validatePatch(
      rehydrated,
      { email: 'new@example.com' },
      { existingId: objId, existingDocument: existingDoc }
    );
    expect(modifiedEmailPatch.valid).toBe(false);
    if (!modifiedEmailPatch.valid) {
      expect(modifiedEmailPatch.issues[0]?.code).toBe('immutable_field');
    }

    const modifiedMetaSourcePut = validateReplace(
      rehydrated,
      {
        ...(ok.valid ? ok.value : {}),
        meta: { source: 'mobile' },
      },
      { existingId: objId, existingDocument: existingDoc }
    );
    expect(modifiedMetaSourcePut.valid).toBe(false);
    if (!modifiedMetaSourcePut.valid) {
      expect(modifiedMetaSourcePut.issues.some((i) => i.code === 'immutable_field')).toBe(true);
    }

    // Rejects catastrophic backtracking ReDoS patterns & conflicting case transforms
    expect(
      () => new Schema({ handle: { type: String, lowercase: true, uppercase: true } })
    ).toThrow(SchemaValidationError);
    expect(() => new Schema({ slow: { type: String, match: '(a+)+' } })).toThrow(
      SchemaValidationError
    );
  });

  it('registers pre/post hooks cleanly in sequential order without leaking callbacks into toSerializableSchema()', async () => {
    const order: string[] = [];
    const postSchema = new Schema({
      title: { type: String, required: true, trim: true },
      slug: { type: String },
    });

    postSchema
      .pre('validate', (ctx) => {
        order.push('pre:validate');
        if (ctx.document && !ctx.document['slug'] && typeof ctx.document['title'] === 'string') {
          ctx.document['slug'] = ctx.document['title'].trim().toLowerCase().replace(/\s+/g, '-');
        }
      })
      .pre('save', (_ctx, next) => {
        order.push('pre:save:cb');
        next();
      })
      .post('save', (ctx) => {
        order.push(`post:save:${String((ctx.result as { ok?: boolean })?.ok)}`);
      });

    // Serialized JSON omits hook callbacks completely
    const serialized = JSON.stringify(postSchema.toSerializableSchema());
    expect(serialized).not.toContain('pre:');
    expect(serialized).not.toContain('post:');

    const doc = { title: 'Hello GitDB' };
    await postSchema.runPreHooks('validate', { operation: 'validate', document: doc });
    await postSchema.runPreHooks('save', { operation: 'save', document: doc });
    await postSchema.runPostHooks('save', {
      operation: 'save',
      document: doc,
      result: { ok: true },
    });

    expect((doc as Record<string, unknown>)['slug']).toBe('hello-gitdb');
    expect(order).toEqual(['pre:validate', 'pre:save:cb', 'post:save:true']);

    // Hook error aborts sequence
    const abortSchema = new Schema({ title: String }).pre('save', (_ctx, next) => {
      next(new Error('blocked_by_hook'));
    });
    await expect(
      abortSchema.runPreHooks('save', { operation: 'save', document: { title: 'x' } })
    ).rejects.toThrow('blocked_by_hook');
  });

  it('registers single-field and compound unique/secondary indexes with validation and JSON round-trip', () => {
    const schema = new Schema({
      email: { type: 'string', required: true, unique: true, caseInsensitive: true },
      phone: { type: 'string', unique: true, sparse: true },
      tenantId: { type: 'string', required: true, index: true },
      slug: { type: 'string', required: true },
      profile: {
        handle: { type: 'string', unique: true, sparse: true },
      },
    }).index({ tenantId: 1, slug: 1 }, { unique: true, name: 'tenant_slug' });

    expect(schema.indexes).toHaveLength(5);
    expect(schema.getUniqueIndexes().map((i) => i.name)).toEqual([
      'email_1',
      'phone_1',
      'profile_handle_1',
      'tenant_slug',
    ]);

    const emailIdx = schema.indexes.find((i) => i.name === 'email_1');
    expect(emailIdx).toMatchObject({
      fields: { email: 1 },
      unique: true,
      caseInsensitive: true,
      sparse: false,
    });

    const serialized = schema.toSerializableSchema();
    const restored = Schema.fromJSON(serialized);
    expect(restored.indexes).toEqual(schema.indexes);
    expect(restored.getUniqueIndexes().map((i) => i.name)).toEqual([
      'email_1',
      'phone_1',
      'profile_handle_1',
      'tenant_slug',
    ]);

    expect(() =>
      new Schema({ email: { type: String, unique: true } }).index(
        { unknownField: 1 },
        { unique: true }
      )
    ).toThrow(/unknown field/i);
    expect(() =>
      new Schema({ email: { type: String, unique: true } }).index({ _id: 1 }, { unique: true })
    ).toThrow(/reserved "_id"/i);
  });

  it('declares ref and onDelete relations, rejects unsafe setNull, validates ObjectIds, and round-trips JSON', () => {
    const validId = generateObjectId();
    const tenantId = generateObjectId();

    const postSchema = new Schema({
      title: { type: String, required: true },
      authorId: {
        type: String,
        required: true,
        ref: 'users',
        onDelete: 'cascade',
      },
      reviewerId: {
        type: String,
        nullable: true,
        ref: { collection: 'users', database: 'auth' },
        onDelete: 'setNull',
      },
      meta: {
        orgId: { type: String, ref: 'orgs' },
      },
      tagIds: [{ type: String, ref: 'tags', onDelete: 'setNull' }],
    });

    expect(postSchema.getRelations()).toEqual([
      {
        fieldPath: 'authorId',
        targetCollection: 'users',
        onDelete: 'cascade',
        isArray: false,
        required: true,
        nullable: false,
      },
      {
        fieldPath: 'reviewerId',
        targetDatabase: 'auth',
        targetCollection: 'users',
        onDelete: 'setNull',
        isArray: false,
        required: false,
        nullable: true,
      },
      {
        fieldPath: 'meta.orgId',
        targetCollection: 'orgs',
        onDelete: 'restrict',
        isArray: false,
        required: false,
        nullable: false,
      },
      {
        fieldPath: 'tagIds',
        targetCollection: 'tags',
        onDelete: 'setNull',
        isArray: true,
        required: false,
        nullable: false,
      },
    ]);

    expect(
      () =>
        new Schema({
          ownerId: { type: String, required: true, ref: 'users', onDelete: 'setNull' },
        })
    ).toThrow(/setNull/i);

    const badRef = validateCreate(postSchema, {
      title: 'Hello',
      authorId: 'not-an-object-id',
      tagIds: [validId, 'bad-tag-id'],
    });
    expect(badRef.valid).toBe(false);
    if (!badRef.valid) {
      expect(badRef.issues.filter((i) => i.code === 'invalid_reference_id')).toHaveLength(2);
    }

    const okRef = validateCreate(postSchema, {
      title: 'Hello',
      authorId: validId,
      reviewerId: null,
      meta: { orgId: tenantId },
      tagIds: [validId],
    });
    expect(okRef.valid).toBe(true);

    const roundTripped = Schema.fromJSON(
      JSON.parse(JSON.stringify(postSchema.toSerializableSchema()))
    );
    expect(roundTripped.getRelations()).toEqual(postSchema.getRelations());
    expect(validateCreate(roundTripped, { title: 'RT', authorId: 'bad' }).valid).toBe(false);
  });
});
