import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@manifold/shared';
import { GatewayError } from '../src/middleware/gateway-error.js';
import { generateBase32Id, generateGatewayKey, hashKeySecret, parseGatewayKey, verifyKeySecret, } from '../src/services/key-service.js';
describe('Gateway Key Service', () => {
    it('generates base32 IDs using allowed charset', () => {
        for (let i = 0; i < 20; i++) {
            const id = generateBase32Id(10);
            expect(id).toMatch(/^[a-z2-7]+$/);
            expect(id.length).toBe(16);
        }
    });
    it('generates a valid gateway key matching the contract', () => {
        const key = generateGatewayKey('dev', 'test-client', {
            scope: { models: ['gpt-4o'] },
            expiresAt: new Date(Date.now() + 86400000),
        });
        expect(key.rawKey.startsWith('gw_dev_')).toBe(true);
        expect(key.id).toMatch(/^[a-z2-7]+$/);
        expect(key.keyHash).toMatch(/^[0-9a-f]{64}$/);
        expect(key.label).toBe('test-client');
        expect(key.scope).toEqual({ models: ['gpt-4o'] });
        expect(key.expiresAt).toBeInstanceOf(Date);
    });
    it('hashes secrets and verifies them in constant time', () => {
        const secret = 'some_random_base64url_secret_value';
        const hash = hashKeySecret(secret);
        expect(verifyKeySecret(secret, hash)).toBe(true);
        expect(verifyKeySecret('wrong_secret', hash)).toBe(false);
    });
    it('parses valid gateway key matching expected environment', () => {
        const generated = generateGatewayKey('prod', 'prod-key');
        const parsed = parseGatewayKey(generated.rawKey, 'prod');
        expect(parsed.env).toBe('prod');
        expect(parsed.id).toBe(generated.id);
        expect(typeof parsed.secret).toBe('string');
        expect(verifyKeySecret(parsed.secret, generated.keyHash)).toBe(true);
    });
    it('rejects gateway key with environment mismatch', () => {
        const devKey = generateGatewayKey('dev', 'dev-key');
        expect(() => parseGatewayKey(devKey.rawKey, 'prod')).toThrowError(GatewayError);
        try {
            parseGatewayKey(devKey.rawKey, 'prod');
        }
        catch (err) {
            const gErr = err;
            expect(gErr.status).toBe(401);
            expect(gErr.code).toBe(ErrorCode.INVALID_API_KEY);
            expect(gErr.message).toContain('environment mismatch');
        }
    });
    it('rejects malformed keys', () => {
        const malformed = ['sk-12345', 'gw_dev', 'gw_invalid_format', 'gw_dev_UPPERCASE_secret'];
        for (const raw of malformed) {
            expect(() => parseGatewayKey(raw, 'dev')).toThrowError(GatewayError);
        }
    });
});
//# sourceMappingURL=key-service.test.js.map