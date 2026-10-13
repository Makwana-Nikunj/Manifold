import crypto from 'node:crypto';
import argon2 from 'argon2';

export const SESSION_COOKIE_NAME = 'manifold_session';
export const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface SessionPayload {
  authenticated: true;
  issuedAt: number;
  exp: number;
  sessionId: string;
}

/**
 * Verifies an admin plaintext password against an Argon2id hash (§6.10, §6.12).
 */
export async function verifyAdminPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/**
 * Computes an Argon2id hash of a plaintext password.
 */
export async function hashAdminPassword(password: string): Promise<string> {
  return await argon2.hash(password, { type: argon2.argon2id });
}

/**
 * Creates a signed stateless session token.
 */
export function createSessionToken(
  sessionSecret: string,
  now = Date.now(),
  customSessionId?: string,
): string {
  const payload: SessionPayload = {
    authenticated: true,
    issuedAt: now,
    exp: now + SESSION_DURATION_MS,
    sessionId: customSessionId || crypto.randomUUID(),
  };
  const payloadStr = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', sessionSecret)
    .update(payloadStr)
    .digest('base64url');
  return `${payloadStr}.${signature}`;
}

/**
 * Verifies a signed stateless session token in constant time.
 */
export function verifySessionToken(
  token: string,
  sessionSecret: string,
  now = Date.now(),
): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadStr, signature] = parts;
  if (!payloadStr || !signature) return null;

  const expectedSig = crypto
    .createHmac('sha256', sessionSecret)
    .update(payloadStr)
    .digest('base64url');

  const sigBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSig);
  if (sigBuffer.length !== expectedBuffer.length) return null;
  if (!crypto.timingSafeEqual(sigBuffer, expectedBuffer)) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(payloadStr, 'base64url').toString('utf8'),
    ) as Partial<SessionPayload>;
    if (payload.authenticated !== true || typeof payload.exp !== 'number') return null;
    if (now > payload.exp) return null;
    return {
      authenticated: true,
      issuedAt: payload.issuedAt ?? now,
      exp: payload.exp,
      sessionId: payload.sessionId || `legacy_${payload.issuedAt ?? now}`,
    };
  } catch {
    return null;
  }
}

export interface LockoutStatus {
  locked: boolean;
  retryAfterSeconds: number;
  attempts: number;
}

interface LockoutRecord {
  attempts: number;
  lockUntil: number;
  lastAttempt: number;
}

/**
 * In-memory progressive lockout tracker (§6.10, Task 5.1).
 * 5 consecutive failed login attempts trigger lockout (starts at 30s, doubles up to 15m).
 */
export class ProgressiveLockout {
  private readonly records = new Map<string, LockoutRecord>();
  private readonly maxFailuresBeforeLock = 5;
  private readonly baseLockoutMs = 30_000; // 30s
  private readonly maxLockoutMs = 15 * 60_000; // 15m

  public check(ip: string, now = Date.now()): LockoutStatus {
    const record = this.records.get(ip);
    if (!record) {
      return { locked: false, retryAfterSeconds: 0, attempts: 0 };
    }

    if (now < record.lockUntil) {
      const remainingMs = record.lockUntil - now;
      return {
        locked: true,
        retryAfterSeconds: Math.ceil(remainingMs / 1000),
        attempts: record.attempts,
      };
    }

    return { locked: false, retryAfterSeconds: 0, attempts: record.attempts };
  }

  public recordFailure(ip: string, now = Date.now()): LockoutStatus {
    let record = this.records.get(ip);
    if (!record) {
      record = { attempts: 0, lockUntil: 0, lastAttempt: now };
      this.records.set(ip, record);
    }

    record.attempts++;
    record.lastAttempt = now;

    if (record.attempts >= this.maxFailuresBeforeLock) {
      const lockMultiplier = Math.pow(2, record.attempts - this.maxFailuresBeforeLock);
      const lockoutMs = Math.min(this.maxLockoutMs, this.baseLockoutMs * lockMultiplier);
      record.lockUntil = now + lockoutMs;

      return {
        locked: true,
        retryAfterSeconds: Math.ceil(lockoutMs / 1000),
        attempts: record.attempts,
      };
    }

    return { locked: false, retryAfterSeconds: 0, attempts: record.attempts };
  }

  public reset(ip: string): void {
    this.records.delete(ip);
  }

  public clearAll(): void {
    this.records.clear();
  }
}

export const defaultLockout = new ProgressiveLockout();
