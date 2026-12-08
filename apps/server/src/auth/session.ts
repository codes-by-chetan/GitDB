import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  AUTH_FILE_VERSION,
  RateLimitError,
  UnauthorizedError,
  type RepoAuthFile,
} from '@gitdb/core';
import { hashPassword, verifyPassword } from './crypto.js';

export interface AdminSessionClaims {
  sub: string;
  role: 'admin';
  csrfToken: string;
  sessionVersion: number;
  iat: number;
  exp: number;
}

export interface AdminAuthOptions {
  envAdminPasswordHash?: string | undefined;
  bootstrapToken?: string | undefined;
  sessionSecret?: string | undefined;
  sessionTtlSec?: number | undefined;
  maxLoginAttemptsPerMinute?: number | undefined;
  onBootstrapTokenGenerated?: ((token: string) => void) | undefined;
}

interface AttemptBucket {
  count: number;
  windowStartMs: number;
}

/**
 * Manages cold-start bootstrap authentication, password login, password rotation,
 * HMAC-signed `HttpOnly` admin sessions, CSRF tokens, and per-IP brute-force protection.
 */
export class AdminAuthService {
  private readonly envAdminPasswordHash?: string | undefined;
  private bootstrapToken?: string | undefined;
  private bootstrapConsumed = false;
  private sessionSecret: Buffer;
  private readonly sessionTtlSec: number;
  private readonly maxAttempts: number;
  private sessionVersion = 1;
  private authRecord?: { username: string; passwordHash: string; updatedAt: string } | undefined;
  private readonly attemptBuckets = new Map<string, AttemptBucket>();

  constructor(options: AdminAuthOptions = {}) {
    this.envAdminPasswordHash = options.envAdminPasswordHash?.trim() || undefined;
    this.sessionTtlSec = options.sessionTtlSec ?? 8 * 3600;
    this.maxAttempts = options.maxLoginAttemptsPerMinute ?? 10;
    this.sessionSecret = options.sessionSecret
      ? Buffer.from(options.sessionSecret, 'utf8')
      : randomBytes(32);

    if (!this.envAdminPasswordHash) {
      if (options.bootstrapToken && options.bootstrapToken.trim().length > 0) {
        this.bootstrapToken = options.bootstrapToken.trim();
      } else {
        this.bootstrapToken = randomBytes(24).toString('base64url');
        options.onBootstrapTokenGenerated?.(this.bootstrapToken);
      }
    }
  }

  public setSessionSecret(secret: string): void {
    if (secret.trim().length > 0) {
      this.sessionSecret = Buffer.from(secret, 'utf8');
    }
  }

  public hydrateAuthFile(authFile: RepoAuthFile | null): void {
    if (!authFile) return;
    this.authRecord = authFile.admin;
    this.bootstrapConsumed = true;
    this.bootstrapToken = undefined;
  }

  public needsAdminPasswordSetup(): boolean {
    return !this.envAdminPasswordHash && !this.authRecord;
  }

  public isBootstrapActive(): boolean {
    return Boolean(!this.bootstrapConsumed && this.bootstrapToken && !this.authRecord);
  }

  private assertNotBruteForced(clientIp: string): void {
    const now = Date.now();
    const bucket = this.attemptBuckets.get(clientIp);
    if (!bucket || now - bucket.windowStartMs > 60_000) {
      if (this.attemptBuckets.size > 2048) {
        const oldest = this.attemptBuckets.keys().next().value;
        if (oldest !== undefined) this.attemptBuckets.delete(oldest);
      }
      this.attemptBuckets.set(clientIp, { count: 1, windowStartMs: now });
      return;
    }

    bucket.count++;
    if (bucket.count > this.maxAttempts) {
      throw new RateLimitError('Too many admin authentication attempts; retry shortly.', 60);
    }
  }

  private clearAttempts(clientIp: string): void {
    this.attemptBuckets.delete(clientIp);
  }

  public async login(
    credentials: {
      username?: string | undefined;
      password?: string | undefined;
      bootstrapToken?: string | undefined;
    },
    clientIp = 'unknown'
  ): Promise<{ cookieToken: string; claims: AdminSessionClaims }> {
    this.assertNotBruteForced(clientIp);

    if (credentials.bootstrapToken !== undefined) {
      if (!this.isBootstrapActive() || !this.bootstrapToken) {
        throw new UnauthorizedError('Bootstrap token is not active or has already been consumed.');
      }
      const supplied = Buffer.from(credentials.bootstrapToken, 'utf8');
      const expected = Buffer.from(this.bootstrapToken, 'utf8');
      if (supplied.byteLength !== expected.byteLength || !timingSafeEqual(supplied, expected)) {
        throw new UnauthorizedError('Invalid bootstrap token.');
      }
      this.clearAttempts(clientIp);
      return this.issueSession('bootstrap-admin');
    }

    const password = credentials.password ?? '';
    const username = credentials.username ?? 'admin';

    // Check env override first (also acts as break-glass recovery).
    if (this.envAdminPasswordHash) {
      const ok = await verifyPassword(password, this.envAdminPasswordHash);
      if (!ok) {
        throw new UnauthorizedError('Invalid admin credentials.');
      }
      this.clearAttempts(clientIp);
      return this.issueSession(username);
    }

    if (!this.authRecord) {
      throw new UnauthorizedError(
        'Admin account is not initialized; authenticate using bootstrap token.'
      );
    }

    if (username !== this.authRecord.username) {
      throw new UnauthorizedError('Invalid admin credentials.');
    }

    const valid = await verifyPassword(password, this.authRecord.passwordHash);
    if (!valid) {
      throw new UnauthorizedError('Invalid admin credentials.');
    }

    this.clearAttempts(clientIp);
    return this.issueSession(this.authRecord.username);
  }

  public async createInitialAdminRecord(
    username: string,
    password: string
  ): Promise<RepoAuthFile['admin']> {
    const passwordHash = await hashPassword(password);
    const admin = {
      username: username.trim() || 'admin',
      passwordHash,
      updatedAt: new Date().toISOString(),
    };
    this.authRecord = admin;
    this.bootstrapConsumed = true;
    this.bootstrapToken = undefined;
    return admin;
  }

  public async rotatePassword(
    currentPassword: string,
    newPassword: string,
    existingAuth: RepoAuthFile | null
  ): Promise<RepoAuthFile> {
    if (!this.authRecord && !this.envAdminPasswordHash) {
      throw new UnauthorizedError('Admin account is not initialized.');
    }

    const hashToCheck = this.authRecord?.passwordHash ?? this.envAdminPasswordHash!;
    const valid = await verifyPassword(currentPassword, hashToCheck);
    if (!valid) {
      throw new UnauthorizedError('Current admin password is incorrect.');
    }

    const nextHash = await hashPassword(newPassword);
    const updatedAdmin = {
      username: this.authRecord?.username ?? 'admin',
      passwordHash: nextHash,
      updatedAt: new Date().toISOString(),
    };
    this.authRecord = updatedAdmin;
    this.sessionVersion++;

    return {
      version: existingAuth?.version ?? AUTH_FILE_VERSION,
      admin: updatedAdmin,
      apiKeys: existingAuth?.apiKeys ?? [],
      ...(existingAuth?.dbUsers ? { dbUsers: existingAuth.dbUsers } : {}),
      ...(existingAuth?.customRoles ? { customRoles: existingAuth.customRoles } : {}),
    };
  }

  public issueSession(username: string): { cookieToken: string; claims: AdminSessionClaims } {
    const nowSec = Math.floor(Date.now() / 1000);
    const claims: AdminSessionClaims = {
      sub: username,
      role: 'admin',
      csrfToken: randomBytes(16).toString('hex'),
      sessionVersion: this.sessionVersion,
      iat: nowSec,
      exp: nowSec + this.sessionTtlSec,
    };

    const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.sessionSecret).update(payloadB64).digest('base64url');
    return { cookieToken: `${payloadB64}.${sig}`, claims };
  }

  public verifySessionCookie(token: string | undefined): AdminSessionClaims {
    if (!token) {
      throw new UnauthorizedError('Admin session cookie missing.');
    }
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0) {
      throw new UnauthorizedError('Malformed admin session cookie.');
    }
    const payloadB64 = token.slice(0, dotIdx);
    const sigB64 = token.slice(dotIdx + 1);

    const expectedSig = createHmac('sha256', this.sessionSecret)
      .update(payloadB64)
      .digest('base64url');
    const suppliedBuf = Buffer.from(sigB64, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (
      suppliedBuf.byteLength !== expectedBuf.byteLength ||
      !timingSafeEqual(suppliedBuf, expectedBuf)
    ) {
      throw new UnauthorizedError('Invalid admin session signature.');
    }

    let claims: AdminSessionClaims;
    try {
      claims = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8')
      ) as AdminSessionClaims;
    } catch {
      throw new UnauthorizedError('Corrupted admin session payload.');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (claims.exp <= nowSec || claims.sessionVersion !== this.sessionVersion) {
      throw new UnauthorizedError('Admin session expired or invalidated.');
    }

    return claims;
  }

  public verifyCsrf(claims: AdminSessionClaims, headerToken: string | undefined): void {
    if (!headerToken) {
      throw new UnauthorizedError('Missing X-CSRF-Token header.');
    }
    const supplied = Buffer.from(headerToken, 'utf8');
    const expected = Buffer.from(claims.csrfToken, 'utf8');
    if (supplied.byteLength !== expected.byteLength || !timingSafeEqual(supplied, expected)) {
      throw new UnauthorizedError('Invalid X-CSRF-Token header.');
    }
  }
}
