import crypto from 'node:crypto';
import { GatewayKeyFormatSchema, ErrorCode, type AppEnv } from '@manifold/shared';
import { GatewayError } from '../middleware/gateway-error.js';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/**
 * Generate a random lowercase base32 ID (RFC 4648 alphabet: a-z, 2-7).
 * 10 bytes = 80 bits = 16 base32 characters.
 */
export function generateBase32Id(byteLength = 10): string {
  const bytes = crypto.randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | (bytes[i] ?? 0);
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31] ?? '';
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31] ?? '';
  }
  return output;
}

/**
 * Hash a secret using SHA-256. Fast cryptographic hash suitable for high-entropy secrets.
 */
export function hashKeySecret(secret: string): string {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

/**
 * Verify a secret against an expected SHA-256 hex hash using constant-time comparison.
 */
export function verifyKeySecret(secret: string, expectedHashHex: string): boolean {
  const candidateHash = hashKeySecret(secret);
  const candidateBuf = Buffer.from(candidateHash, 'hex');
  const expectedBuf = Buffer.from(expectedHashHex, 'hex');

  if (candidateBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

export interface GeneratedGatewayKey {
  rawKey: string;
  id: string;
  label: string;
  keyHash: string;
  scope: Record<string, unknown> | null;
  expiresAt: Date | null;
}

/**
 * Generate a new gateway key.
 * Format: gw_<env>_<id>_<secret>
 * The rawKey must be shown to the user once and is never stored in the database.
 */
export function generateGatewayKey(
  env: AppEnv,
  label: string,
  options?: {
    scope?: Record<string, unknown> | null;
    expiresAt?: Date | null;
  },
): GeneratedGatewayKey {
  const id = generateBase32Id(10);
  const secret = crypto.randomBytes(32).toString('base64url');
  const rawKey = `gw_${env}_${id}_${secret}`;

  // Validate format against shared schema
  GatewayKeyFormatSchema.parse(rawKey);

  const keyHash = hashKeySecret(secret);

  return {
    rawKey,
    id,
    label,
    keyHash,
    scope: options?.scope ?? null,
    expiresAt: options?.expiresAt ?? null,
  };
}

export interface ParsedGatewayKey {
  env: AppEnv;
  id: string;
  secret: string;
}

/**
 * Parse and validate a gateway key from a Bearer token.
 * Validates format and verifies that the key's environment matches APP_ENV.
 */
export function parseGatewayKey(rawKey: string, expectedEnv: AppEnv): ParsedGatewayKey {
  const parseResult = GatewayKeyFormatSchema.safeParse(rawKey);
  if (!parseResult.success) {
    throw new GatewayError({
      message: 'Invalid API key format. Expected gw_<env>_<id>_<secret>',
      code: ErrorCode.INVALID_API_KEY,
    });
  }

  const parts = rawKey.split('_');
  if (parts.length < 4 || parts[0] !== 'gw') {
    throw new GatewayError({
      message: 'Invalid API key format',
      code: ErrorCode.INVALID_API_KEY,
    });
  }

  const env = parts[1] as AppEnv;
  const id = parts[2] ?? '';
  const secret = parts.slice(3).join('_');

  if (env !== expectedEnv) {
    throw new GatewayError({
      message: `API key environment mismatch: key is for "${env}" but gateway is running in "${expectedEnv}"`,
      code: ErrorCode.INVALID_API_KEY,
    });
  }

  return { env, id, secret };
}
