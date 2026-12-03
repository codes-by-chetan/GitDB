import { describe, expect, it } from 'vitest';
import { SchemaValidationError } from '@gitdb/schema';
import {
  ConflictError,
  PreconditionFailedError,
  RateLimitError,
  redactSensitiveStrings,
  ServiceUnavailableError,
  toPublicErrorPayload,
} from '../src/index.js';

describe('domain errors and sanitization', () => {
  it('maps domain errors and SchemaValidationError to exact HTTP statuses', () => {
    const conflict = toPublicErrorPayload(new ConflictError('SHA conflict'));
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.error.code).toBe('CONFLICT');

    const precond = toPublicErrorPayload(new PreconditionFailedError());
    expect(precond.statusCode).toBe(412);

    const rate = toPublicErrorPayload(new RateLimitError('Slow down', 42));
    expect(rate.statusCode).toBe(429);
    expect(rate.headers['Retry-After']).toBe('42');

    const unavail = toPublicErrorPayload(new ServiceUnavailableError('Bootstrapping', 10));
    expect(unavail.statusCode).toBe(503);
    expect(unavail.headers['Retry-After']).toBe('10');

    const schemaErr = toPublicErrorPayload(
      new SchemaValidationError('Invalid field', [
        { path: 'email', code: 'required', message: 'req' },
      ])
    );
    expect(schemaErr.statusCode).toBe(422);
    expect(schemaErr.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('redacts PATs, Bearer tokens, API keys, and custom secrets from errors', () => {
    const pat = 'github_pat_11AAAAA000000000000000_SecretValue12345';
    const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const cleaned = redactSensitiveStrings(
      `Authorization: Bearer ${pat} key=${encKey} app=gdb_live_abc123xyz`,
      [encKey]
    );
    expect(cleaned).not.toContain(pat);
    expect(cleaned).not.toContain(encKey);
    expect(cleaned).not.toContain('gdb_live_abc123xyz');

    const mapped = toPublicErrorPayload(
      new ConflictError(`Failed using ${pat}`, { pat: pat, authorization: 'Bearer abc' }),
      [pat]
    );
    expect(JSON.stringify(mapped)).not.toContain(pat);
  });

  it('masks unexpected internal errors cleanly without leaking causes', () => {
    const mapped = toPublicErrorPayload(new Error('Raw stack trace with ghp_secret123456789'));
    expect(mapped.statusCode).toBe(500);
    expect(mapped.body.error.message).toBe('An unexpected internal error occurred.');
  });
});
