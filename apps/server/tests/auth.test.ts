import { describe, expect, it } from 'vitest';
import { ForbiddenError, RateLimitError, UnauthorizedError } from '@gitdb/core';
import { ApiKeyService } from '../src/auth/api-keys.js';
import { AdminAuthService } from '../src/auth/session.js';

describe('AdminAuthService and ApiKeyService', () => {
  it('gates bootstrap setup, validates sessions + CSRF, and invalidates bootstrap after init', async () => {
    let generatedToken = '';
    const auth = new AdminAuthService({
      maxLoginAttemptsPerMinute: 3,
      onBootstrapTokenGenerated: (t) => {
        generatedToken = t;
      },
    });

    expect(auth.isBootstrapActive()).toBe(true);
    expect(generatedToken.length).toBeGreaterThan(10);

    // Bootstrap login issues valid session cookie + CSRF token
    const bootSession = await auth.login({ bootstrapToken: generatedToken }, '10.0.0.1');
    const verified = auth.verifySessionCookie(bootSession.cookieToken);
    expect(verified.sub).toBe('bootstrap-admin');

    expect(() => auth.verifyCsrf(verified, undefined)).toThrow(UnauthorizedError);
    expect(() => auth.verifyCsrf(verified, verified.csrfToken)).not.toThrow();

    // Initialize admin account; bootstrap token must immediately stop working
    const adminRec = await auth.createInitialAdminRecord('admin', 'SuperSecretAdmin1!');
    expect(auth.isBootstrapActive()).toBe(false);
    await expect(auth.login({ bootstrapToken: generatedToken }, '10.0.0.2')).rejects.toBeInstanceOf(
      UnauthorizedError
    );

    // Normal password login works & rotation invalidates prior sessions
    const adminSession = await auth.login(
      { username: adminRec.username, password: 'SuperSecretAdmin1!' },
      '10.0.0.3'
    );
    await auth.rotatePassword('SuperSecretAdmin1!', 'RotatedAdminPass2!', null);
    expect(() => auth.verifySessionCookie(adminSession.cookieToken)).toThrow(UnauthorizedError);

    // Brute force protection triggers 429 after maxAttempts
    await expect(auth.login({ username: 'admin', password: 'bad' }, '10.0.0.9')).rejects.toThrow();
    await expect(auth.login({ username: 'admin', password: 'bad' }, '10.0.0.9')).rejects.toThrow();
    await expect(auth.login({ username: 'admin', password: 'bad' }, '10.0.0.9')).rejects.toThrow();
    await expect(
      auth.login({ username: 'admin', password: 'bad' }, '10.0.0.9')
    ).rejects.toBeInstanceOf(RateLimitError);
  });

  it('enforces API key scopes, collection restrictions, rotation, and revocation', () => {
    const keys = new ApiKeyService();
    const { record, plaintextKey } = keys.createKey({
      name: 'Read Users Key',
      scopes: ['documents:read', 'collections:read'],
      collections: ['users'],
    });

    expect(keys.authenticate(plaintextKey, 'documents:read', 'users').id).toBe(record.id);
    expect(() => keys.authenticate(plaintextKey, 'documents:write', 'users')).toThrow(
      ForbiddenError
    );
    expect(() => keys.authenticate(plaintextKey, 'documents:read', 'orders')).toThrow(
      ForbiddenError
    );

    // Rotate invalidates old key and creates active replacement
    const rotated = keys.rotateKey(record.id);
    expect(() => keys.authenticate(plaintextKey, 'documents:read', 'users')).toThrow(
      UnauthorizedError
    );
    expect(keys.authenticate(rotated.plaintextKey, 'documents:read', 'users').id).toBe(
      rotated.record.id
    );

    // Revoke disables replacement immediately
    keys.revokeKey(rotated.record.id);
    expect(() => keys.authenticate(rotated.plaintextKey, 'documents:read', 'users')).toThrow(
      UnauthorizedError
    );
  });
});
