import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigurationError } from '@gitdb/core';
import {
  decryptJson,
  encryptJson,
  generateApiKey,
  hashPassword,
  parseEncryptionKey,
  verifyApiKeyHash,
  verifyPassword,
} from '../src/auth/crypto.js';

describe('AES-256-GCM encryption and credential hashing', () => {
  it('parses 64-hex and base64 256-bit keys and rejects invalid lengths', () => {
    const raw = randomBytes(32);
    expect(parseEncryptionKey(raw.toString('hex')).equals(raw)).toBe(true);
    expect(parseEncryptionKey(raw.toString('base64')).equals(raw)).toBe(true);

    expect(() => parseEncryptionKey('too-short')).toThrow(ConfigurationError);
    expect(() => parseEncryptionKey('')).toThrow(ConfigurationError);
  });

  it('encrypts/decrypts JSON with AES-256-GCM and rejects tampering, wrong key, or wrong AAD', () => {
    const key = randomBytes(32);
    const wrongKey = randomBytes(32);
    const secret = { sessionSecret: 'abc123', webhook: 'whsec_xyz' };

    const encrypted = encryptJson(secret, key, 'gitdb:repo-secrets:v1');
    expect(decryptJson<typeof secret>(encrypted, key, 'gitdb:repo-secrets:v1')).toEqual(secret);

    expect(() => decryptJson(encrypted, wrongKey, 'gitdb:repo-secrets:v1')).toThrow(
      ConfigurationError
    );
    expect(() => decryptJson(encrypted, key, 'wrong-aad')).toThrow(ConfigurationError);

    const tampered = { ...encrypted, ciphertext: 'AAAA' };
    expect(() => decryptJson(tampered, key, 'gitdb:repo-secrets:v1')).toThrow(ConfigurationError);
  });

  it('hashes and verifies scrypt admin passwords and high-entropy API keys', async () => {
    const pwHash = await hashPassword('CorrectHorseBattery99!');
    expect(pwHash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('CorrectHorseBattery99!', pwHash)).toBe(true);
    expect(await verifyPassword('WrongPassword', pwHash)).toBe(false);

    const key = generateApiKey();
    expect(key.plaintextKey.startsWith('gdb_live_')).toBe(true);
    expect(verifyApiKeyHash(key.plaintextKey, key.hash)).toBe(true);
    expect(verifyApiKeyHash(`${key.plaintextKey}x`, key.hash)).toBe(false);
  });
});
