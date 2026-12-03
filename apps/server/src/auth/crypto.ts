import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';
import { ConfigurationError, type RepoEncryptedSecretsFile } from '@gitdb/core';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LEN = 32;
const SCRYPT_MAXMEM = 32 * 1024 * 1024;
const GCM_IV_LEN = 12;
const GCM_TAG_LEN = 16;

/**
 * Parses a 256-bit `GITDB_ENCRYPTION_KEY` from 64-char hex or base64 encoding.
 */
export function parseEncryptionKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new ConfigurationError('GITDB_ENCRYPTION_KEY is empty.');
  }

  let buf: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    buf = Buffer.from(trimmed, 'hex');
  } else {
    buf = Buffer.from(trimmed, 'base64');
  }

  if (buf.byteLength !== 32) {
    throw new ConfigurationError(
      'GITDB_ENCRYPTION_KEY must decode to exactly 32 bytes (256 bits) via 64-char hex or base64.'
    );
  }
  return buf;
}

/**
 * Encrypts a JSON-serializable payload using AES-256-GCM bound to an AAD context string.
 */
export function encryptJson(
  payload: unknown,
  key: Buffer,
  aadContext: string
): RepoEncryptedSecretsFile {
  if (key.byteLength !== 32) {
    throw new ConfigurationError('Encryption key must be 32 bytes.');
  }
  const iv = randomBytes(GCM_IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LEN });
  cipher.setAAD(Buffer.from(aadContext, 'utf8'));

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    version: 1,
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Decrypts and authenticates an AES-256-GCM encrypted `.gitdb/secrets.enc.json` payload.
 */
export function decryptJson<T>(
  encryptedFile: RepoEncryptedSecretsFile,
  key: Buffer,
  aadContext: string
): T {
  if (
    encryptedFile.version !== 1 ||
    encryptedFile.algorithm !== 'aes-256-gcm' ||
    key.byteLength !== 32
  ) {
    throw new ConfigurationError('Unsupported encrypted secrets format or invalid key size.');
  }

  try {
    const iv = Buffer.from(encryptedFile.iv, 'base64');
    const tag = Buffer.from(encryptedFile.tag, 'base64');
    const ciphertext = Buffer.from(encryptedFile.ciphertext, 'base64');

    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LEN });
    decipher.setAAD(Buffer.from(aadContext, 'utf8'));
    decipher.setAuthTag(tag);

    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
      'utf8'
    );
    return JSON.parse(plaintext) as T;
  } catch (err) {
    throw new ConfigurationError(
      'Failed to decrypt encrypted secrets; verify GITDB_ENCRYPTION_KEY matches.',
      undefined,
      err
    );
  }
}

function scryptAsync(
  password: string,
  salt: Buffer,
  n: number,
  r: number,
  p: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      SCRYPT_KEY_LEN,
      { N: n, r, p, maxmem: SCRYPT_MAXMEM },
      (err, derived) => {
        if (err) reject(err);
        else resolve(derived);
      }
    );
  });
}

/**
 * Hashes an admin password using `scrypt` with random 16-byte salt (safe under 512 MB RAM).
 */
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 8) {
    throw new ConfigurationError('Admin password must be at least 8 characters.');
  }
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

/**
 * Verifies a password against a stored `scrypt$...` hash using constant-time comparison.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltB64 = parts[4];
  const hashB64 = parts[5];

  if (
    !Number.isInteger(n) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    !saltB64 ||
    !hashB64
  ) {
    return false;
  }

  try {
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const derived = await scryptAsync(password, salt, n, r, p);
    if (derived.byteLength !== expected.byteLength) {
      return false;
    }
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export interface GeneratedApiKey {
  id: string;
  prefix: string;
  plaintextKey: string;
  hash: string;
}

/**
 * Hashes a high-entropy API key with SHA-256 for fast constant-time verification without storing plaintext.
 */
export function hashApiKey(rawKey: string): string {
  const digest = createHash('sha256').update(rawKey, 'utf8').digest('hex');
  return `sha256$${digest}`;
}

/**
 * Verifies an API key against its stored hash in constant time.
 */
export function verifyApiKeyHash(rawKey: string, storedHash: string): boolean {
  if (!storedHash.startsWith('sha256$')) return false;
  const candidate = Buffer.from(hashApiKey(rawKey), 'utf8');
  const expected = Buffer.from(storedHash, 'utf8');
  if (candidate.byteLength !== expected.byteLength) return false;
  return timingSafeEqual(candidate, expected);
}

/**
 * Generates a high-entropy application API key (`gdb_live_<id>_<secret>`).
 */
export function generateApiKey(): GeneratedApiKey {
  const id = randomBytes(6).toString('hex');
  const secret = randomBytes(24).toString('base64url');
  const plaintextKey = `gdb_live_${id}_${secret}`;
  return {
    id,
    prefix: `gdb_live_${id}`,
    plaintextKey,
    hash: hashApiKey(plaintextKey),
  };
}
