import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { ApiError } from './ApiError.js';

export type UserRole = 'member' | 'admin';

export interface AuthTokenPayload {
  sub: string;
  jti: string;
  role: UserRole;
  iat: number;
  exp: number;
}

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

function deriveScrypt(password: string, saltHex: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, saltHex, SCRYPT_KEY_LENGTH, SCRYPT_PARAMS, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const saltHex = randomBytes(16).toString('hex');
  const derived = await deriveScrypt(password, saltHex);
  return `scrypt$${saltHex}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const saltHex = parts[1];
  const expectedHex = parts[2];
  if (!saltHex || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = await deriveScrypt(password, saltHex);
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

export function generateSessionId(): string {
  return randomBytes(16).toString('hex');
}

function encodeBase64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function decodeBase64UrlJson<T>(segment: string): T {
  const raw = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(raw) as T;
}

export function signAccessToken(
  claims: Omit<AuthTokenPayload, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds: number
): string {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const fullPayload: AuthTokenPayload = {
    ...claims,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
  };

  const headerSegment = encodeBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadSegment = encodeBase64Url(JSON.stringify(fullPayload));
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest('base64url');

  return `${signingInput}.${signature}`;
}

export function verifyAccessToken(token: string, secret: string): AuthTokenPayload {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new ApiError(401, 'Malformed authentication token.', 'INVALID_TOKEN');
  }

  const [headerSegment, payloadSegment, signatureSegment] = parts;
  if (!headerSegment || !payloadSegment || !signatureSegment) {
    throw new ApiError(401, 'Malformed authentication token.', 'INVALID_TOKEN');
  }

  const signingInput = `${headerSegment}.${payloadSegment}`;
  const expectedSig = createHmac('sha256', secret).update(signingInput).digest();
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(signatureSegment, 'base64url');
  } catch {
    throw new ApiError(401, 'Invalid token signature.', 'INVALID_TOKEN');
  }

  if (expectedSig.length !== providedSig.length || !timingSafeEqual(expectedSig, providedSig)) {
    throw new ApiError(401, 'Invalid authentication token.', 'INVALID_TOKEN');
  }

  let header: { alg?: unknown; typ?: unknown };
  let payload: Partial<AuthTokenPayload>;
  try {
    header = decodeBase64UrlJson<{ alg?: unknown; typ?: unknown }>(headerSegment);
    payload = decodeBase64UrlJson<Partial<AuthTokenPayload>>(payloadSegment);
  } catch {
    throw new ApiError(401, 'Unreadable authentication token.', 'INVALID_TOKEN');
  }

  if (header.alg !== 'HS256') {
    throw new ApiError(401, 'Unsupported token algorithm.', 'INVALID_TOKEN');
  }

  if (
    typeof payload.sub !== 'string' ||
    typeof payload.jti !== 'string' ||
    (payload.role !== 'member' && payload.role !== 'admin') ||
    typeof payload.iat !== 'number' ||
    typeof payload.exp !== 'number'
  ) {
    throw new ApiError(401, 'Invalid token claims.', 'INVALID_TOKEN');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (payload.exp <= nowSeconds) {
    throw new ApiError(
      401,
      'Authentication session expired. Please sign in again.',
      'TOKEN_EXPIRED'
    );
  }

  return payload as AuthTokenPayload;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) {
    return result;
  }

  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = pair.slice(0, eqIndex).trim();
    const rawVal = pair.slice(eqIndex + 1).trim();
    if (!key) {
      continue;
    }
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export interface CookieSerializeOptions {
  maxAgeSeconds?: number | undefined;
  httpOnly?: boolean | undefined;
  sameSite?: 'Lax' | 'Strict' | 'None' | undefined;
  secure?: boolean | undefined;
  path?: string | undefined;
}

export function formatCookieHeader(
  name: string,
  value: string,
  options: CookieSerializeOptions = {}
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? '/'}`];
  if (options.maxAgeSeconds !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`);
  }
  if (options.httpOnly ?? true) {
    parts.push('HttpOnly');
  }
  parts.push(`SameSite=${options.sameSite ?? 'Lax'}`);
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}
