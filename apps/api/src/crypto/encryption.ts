import crypto from 'node:crypto';
import { Secret } from '@manifold/shared';

const ALGORITHM = 'aes-256-gcm';
const NONCE_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const KEY_LENGTH_BYTES = 32;

export interface EncryptedPayload {
  data: Buffer;
  keyVersion: string;
}

export type KeyRing = Record<string, Buffer>;

/**
 * Parse and validate the ENC_KEYS environment variable.
 * Must be a JSON object mapping version strings to 32-byte base64 strings.
 */
export function parseKeyRing(rawJson: string): KeyRing {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(`Failed to parse ENC_KEYS as JSON: ${(err as Error).message}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ENC_KEYS must be a JSON object mapping key versions to base64 strings');
  }

  const keyring: KeyRing = {};

  for (const [version, b64Value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof b64Value !== 'string') {
      throw new Error(`Encryption key for version "${version}" must be a string`);
    }

    const keyBuf = Buffer.from(b64Value, 'base64');
    if (keyBuf.length !== KEY_LENGTH_BYTES) {
      throw new Error(
        `Encryption key for version "${version}" must be exactly 32 bytes (got ${keyBuf.length})`,
      );
    }

    keyring[version] = keyBuf;
  }

  if (Object.keys(keyring).length === 0) {
    throw new Error('ENC_KEYS must contain at least one key version');
  }

  return keyring;
}

/**
 * Generate AAD from accountId and keyVersion.
 * §6.10: AAD = account ID + key version
 */
export function buildAAD(accountId: string, keyVersion: string): Buffer {
  return Buffer.from(`${accountId}:${keyVersion}`, 'utf8');
}

/**
 * Encrypt credentials using AES-256-GCM.
 * Output packed format: Nonce (12B) + AuthTag (16B) + Ciphertext.
 */
export function encryptCredentials(
  plaintext: string | Secret,
  accountId: string,
  keyVersion: string,
  keyring: KeyRing,
): Buffer {
  const key = keyring[keyVersion];
  if (!key) {
    throw new Error(`Encryption key version "${keyVersion}" not found in keyring`);
  }

  const rawPlaintext = typeof plaintext === 'string' ? plaintext : plaintext.unwrap();
  const nonce = crypto.randomBytes(NONCE_LENGTH_BYTES);
  const aad = buildAAD(accountId, keyVersion);

  const cipher = crypto.createCipheriv(ALGORITHM, key, nonce);
  cipher.setAAD(aad);

  const ciphertext = Buffer.concat([cipher.update(rawPlaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return Buffer.concat([nonce, authTag, ciphertext]);
}

/**
 * Decrypt credentials using AES-256-GCM.
 * Validates nonce, auth tag, ciphertext, and AAD.
 * Returns the decrypted plaintext wrapped in a Secret.
 */
export function decryptCredentials(
  encryptedData: Buffer,
  accountId: string,
  keyVersion: string,
  keyring: KeyRing,
): Secret {
  const key = keyring[keyVersion];
  if (!key) {
    throw new Error(`Encryption key version "${keyVersion}" not found in keyring`);
  }

  const minLength = NONCE_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES;
  if (encryptedData.length < minLength) {
    throw new Error(`Ciphertext buffer too short: ${encryptedData.length} bytes`);
  }

  const nonce = encryptedData.subarray(0, NONCE_LENGTH_BYTES);
  const authTag = encryptedData.subarray(
    NONCE_LENGTH_BYTES,
    NONCE_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES,
  );
  const ciphertext = encryptedData.subarray(NONCE_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES);
  const aad = buildAAD(accountId, keyVersion);

  const decipher = crypto.createDecipheriv(ALGORITHM, key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);

  const plaintextBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return Secret.from(plaintextBuf.toString('utf8'));
}
