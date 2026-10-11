import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import { createLogger, REDACT_PATHS } from '../src/observability/index.js';
describe('Log redaction', () => {
    it('includes critical security paths in REDACT_PATHS', () => {
        expect(REDACT_PATHS).toContain('req.headers.authorization');
        expect(REDACT_PATHS).toContain('req.headers.cookie');
        expect(REDACT_PATHS).toContain('apiKey');
        expect(REDACT_PATHS).toContain('credential');
        expect(REDACT_PATHS).toContain('credentials');
        expect(REDACT_PATHS).toContain('credentials_enc');
        expect(REDACT_PATHS).toContain('password');
        expect(REDACT_PATHS).toContain('passwordHash');
        expect(REDACT_PATHS).toContain('secret');
        expect(REDACT_PATHS).toContain('sessionSecret');
        expect(REDACT_PATHS).toContain('encKeys');
        expect(REDACT_PATHS).toContain('key_hash');
    });
    it('redacts sensitive fields in structured log output', () => {
        const logs = [];
        const stream = new Writable({
            write(chunk, _encoding, callback) {
                logs.push(chunk.toString());
                callback();
            },
        });
        const testLogger = createLogger(stream);
        testLogger.info({
            requestId: 'req-12345',
            apiKey: 'sk-proj-super-secret-key-12345',
            password: 'my-plain-text-admin-password',
            secret: 'very-secret-gateway-token',
            sessionSecret: 'long-session-secret-key',
            safeMetadata: { provider: 'openai', model: 'gpt-4o' },
        }, 'Test log line with secrets');
        expect(logs.length).toBeGreaterThan(0);
        const firstLog = logs[0];
        expect(firstLog).toBeDefined();
        if (!firstLog)
            return;
        const parsed = JSON.parse(firstLog);
        // Redacted fields must equal '[REDACTED]'
        expect(parsed['apiKey']).toBe('[REDACTED]');
        expect(parsed['password']).toBe('[REDACTED]');
        expect(parsed['secret']).toBe('[REDACTED]');
        expect(parsed['sessionSecret']).toBe('[REDACTED]');
        // Raw secrets must NEVER be present anywhere in the logged string
        expect(firstLog).not.toContain('sk-proj-super-secret-key-12345');
        expect(firstLog).not.toContain('my-plain-text-admin-password');
        expect(firstLog).not.toContain('very-secret-gateway-token');
        expect(firstLog).not.toContain('long-session-secret-key');
        // Safe metadata must be preserved
        expect(parsed['requestId']).toBe('req-12345');
        const safeMeta = parsed['safeMetadata'];
        expect(safeMeta?.model).toBe('gpt-4o');
    });
});
//# sourceMappingURL=redaction.test.js.map