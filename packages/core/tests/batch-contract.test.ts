import { describe, expect, it } from 'vitest';
import { ValidationError, validateBatchOperations } from '../src/index.js';

describe('Batch operation contract validation (TASK-070)', () => {
  it('validates, normalizes, and enforces duplicate, traversal, count, and byte bounds', () => {
    const valid = validateBatchOperations([
      {
        kind: 'put',
        path: '/databases/app/collections/users/aa/id.json',
        content: { a: 1 },
        precondition: { kind: 'absent' },
      },
      { kind: 'delete', path: 'databases/app/indexes/old.json', allowMissing: true },
    ]);

    expect(valid).toHaveLength(2);
    expect(valid[0]?.path).toBe('databases/app/collections/users/aa/id.json');
    expect(valid[0]?.serializedContent).toContain('"a": 1');

    expect(() => validateBatchOperations([])).toThrow(ValidationError);

    expect(() =>
      validateBatchOperations([
        { kind: 'put', path: 'a/b.json', content: 'x', precondition: { kind: 'any' } },
        { kind: 'delete', path: 'a/b.json' },
      ])
    ).toThrow(ValidationError);

    for (const unsafePath of ['../escape.json', 'dir\\file.json', 'dir/', '.']) {
      expect(() =>
        validateBatchOperations([
          { kind: 'put', path: unsafePath, content: 'x', precondition: { kind: 'any' } },
        ])
      ).toThrow(ValidationError);
    }

    expect(() =>
      validateBatchOperations(
        [
          { kind: 'put', path: 'a.json', content: 'x', precondition: { kind: 'any' } },
          { kind: 'put', path: 'b.json', content: 'y', precondition: { kind: 'any' } },
        ],
        { maxBatchOps: 1 }
      )
    ).toThrow(ValidationError);

    expect(() =>
      validateBatchOperations(
        [
          {
            kind: 'put',
            path: 'big.json',
            content: 'x'.repeat(2048),
            precondition: { kind: 'any' },
          },
        ],
        { maxBatchBytes: 1024 }
      )
    ).toThrow(ValidationError);
  });
});
