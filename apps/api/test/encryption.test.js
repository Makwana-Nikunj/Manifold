import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Secret } from '@manifold/shared';
import { decryptCredentials, encryptCredentials, parseKeyRing, } from '../src/crypto/encryption.js';
describe('Credential Encryption (AES-256-GCM)', () => {
    const keyV1 = crypto.randomBytes(32);
    const keyV2 = crypto.randomBytes(32);
    const keyring = {
        v1: keyV1,
        v2: keyV2,
    };
    it('successfully encrypts and decrypts credentials', () => {
        const rawApiKey = 'sk-proj-test1234567890abcdef';
        const accountId = 'acc_openai_main';
        const encrypted = encryptCredentials(rawApiKey, accountId, 'v1', keyring);
        expect(encrypted).toBeInstanceOf(Buffer);
        expect(encrypted.length).toBeGreaterThan(28);
        const decrypted = decryptCredentials(encrypted, accountId, 'v1', keyring);
        expect(decrypted).toBeInstanceOf(Secret);
        expect(decrypted.unwrap()).toBe(rawApiKey);
        expect(decrypted.toString()).toBe('[redacted]');
    });
    it('accepts Secret as plaintext input', () => {
        const secret = Secret.from('my-secret-token');
        const accountId = 'acc_anthropic_1';
        const encrypted = encryptCredentials(secret, accountId, 'v1', keyring);
        const decrypted = decryptCredentials(encrypted, accountId, 'v1', keyring);
        expect(decrypted.unwrap()).toBe('my-secret-token');
    });
    it('fails decryption with wrong key', () => {
        const rawApiKey = 'sk-secret-payload';
        const accountId = 'acc_1';
        const encrypted = encryptCredentials(rawApiKey, accountId, 'v1', keyring);
        const wrongKeyring = {
            v1: crypto.randomBytes(32),
        };
        expect(() => decryptCredentials(encrypted, accountId, 'v1', wrongKeyring)).toThrow();
    });
    it('fails decryption when ciphertext is tampered', () => {
        const rawApiKey = 'sk-secret-payload';
        const accountId = 'acc_1';
        const encrypted = encryptCredentials(rawApiKey, accountId, 'v1', keyring);
        // Tamper with ciphertext byte (past 12-byte nonce and 16-byte tag)
        encrypted[29] = (encrypted[29] ?? 0) ^ 1;
        expect(() => decryptCredentials(encrypted, accountId, 'v1', keyring)).toThrow();
    });
    it('fails decryption when auth tag is tampered', () => {
        const rawApiKey = 'sk-secret-payload';
        const accountId = 'acc_1';
        const encrypted = encryptCredentials(rawApiKey, accountId, 'v1', keyring);
        // Tamper with auth tag byte (index 15)
        encrypted[15] = (encrypted[15] ?? 0) ^ 1;
        expect(() => decryptCredentials(encrypted, accountId, 'v1', keyring)).toThrow();
    });
    it('fails decryption when nonce is tampered', () => {
        const rawApiKey = 'sk-secret-payload';
        const accountId = 'acc_1';
        const encrypted = encryptCredentials(rawApiKey, accountId, 'v1', keyring);
        // Tamper with nonce byte (index 2)
        encrypted[2] = (encrypted[2] ?? 0) ^ 1;
        expect(() => decryptCredentials(encrypted, accountId, 'v1', keyring)).toThrow();
    });
    it('fails decryption when AAD (accountId) does not match', () => {
        const rawApiKey = 'sk-secret-payload';
        const encrypted = encryptCredentials(rawApiKey, 'acc_legit', 'v1', keyring);
        expect(() => decryptCredentials(encrypted, 'acc_imposter', 'v1', keyring)).toThrow();
    });
    it('supports key rotation from v1 to v2', () => {
        const rawApiKey = 'sk-rotation-test';
        const accountId = 'acc_rotating';
        // 1. Encrypted under v1
        const encryptedV1 = encryptCredentials(rawApiKey, accountId, 'v1', keyring);
        const decryptedV1 = decryptCredentials(encryptedV1, accountId, 'v1', keyring);
        expect(decryptedV1.unwrap()).toBe(rawApiKey);
        // 2. Re-encrypt under v2
        const encryptedV2 = encryptCredentials(decryptedV1, accountId, 'v2', keyring);
        const decryptedV2 = decryptCredentials(encryptedV2, accountId, 'v2', keyring);
        expect(decryptedV2.unwrap()).toBe(rawApiKey);
    });
    describe('parseKeyRing', () => {
        it('parses valid JSON keyring', () => {
            const v1B64 = crypto.randomBytes(32).toString('base64');
            const v2B64 = crypto.randomBytes(32).toString('base64');
            const json = JSON.stringify({ v1: v1B64, v2: v2B64 });
            const parsed = parseKeyRing(json);
            expect(parsed['v1']).toBeDefined();
            expect(parsed['v2']).toBeDefined();
            expect(parsed['v1'].length).toBe(32);
            expect(parsed['v2'].length).toBe(32);
        });
        it('rejects invalid JSON', () => {
            expect(() => parseKeyRing('not-json')).toThrow(/Failed to parse ENC_KEYS/);
        });
        it('rejects keys that are not 32 bytes', () => {
            const shortKey = Buffer.from('too-short').toString('base64');
            const json = JSON.stringify({ v1: shortKey });
            expect(() => parseKeyRing(json)).toThrow(/must be exactly 32 bytes/);
        });
        it('rejects empty keyring', () => {
            expect(() => parseKeyRing('{}')).toThrow(/must contain at least one key version/);
        });
    });
});
//# sourceMappingURL=encryption.test.js.map