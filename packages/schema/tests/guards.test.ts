import { describe, expect, it } from 'vitest';
import {
  assertDocumentSizeWithinLimit,
  generateObjectId,
  prepareUserPayload,
  sanitizePayload,
  SchemaValidationError,
} from '../src/index.js';

describe('payload security guards', () => {
  it('blocks prototype pollution via JSON.parse("__proto__") and constructor keys', () => {
    const pollutedJson = JSON.parse('{"name":"Alice","__proto__":{"isAdmin":true}}') as unknown;
    expect(() => sanitizePayload(pollutedJson)).toThrow(SchemaValidationError);
    expect(({} as Record<string, unknown>)['isAdmin']).toBeUndefined();

    const nestedConstructor = { items: [{ constructor: { prototype: { hacked: true } } }] };
    expect(() => sanitizePayload(nestedConstructor)).toThrow(SchemaValidationError);
  });

  it('enforces nesting depth and serialized byte size limits', () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 40; i++) {
      deep = { child: deep };
    }
    expect(() => sanitizePayload(deep, { maxDepth: 10 })).toThrow(SchemaValidationError);

    expect(() => assertDocumentSizeWithinLimit({ text: 'a'.repeat(500) }, 128)).toThrow(
      SchemaValidationError
    );
  });

  it('protects reserved fields on create vs update/replace', () => {
    expect(() =>
      prepareUserPayload({ _id: generateObjectId(), name: 'Bob' }, { mode: 'create' })
    ).toThrow(SchemaValidationError);

    expect(() =>
      prepareUserPayload({ createdAt: '2026-01-01T00:00:00.000Z' }, { mode: 'create' })
    ).toThrow(SchemaValidationError);

    const existingId = generateObjectId();
    const putPayload = prepareUserPayload(
      { _id: existingId, name: 'Bob', createdAt: 'spoof', updatedAt: 'spoof' },
      { mode: 'put', existingId }
    );
    expect(putPayload).toEqual({ name: 'Bob' });
  });
});
