import { describe, it, expect, beforeAll } from 'vitest';
import { loadConfig } from '../src/config/index.js';
import { buildServer } from '../src/server.js';
describe('Request ID middleware', () => {
    let server;
    beforeAll(async () => {
        process.env['NODE_ENV'] = 'test';
        process.env['APP_ENV'] = 'dev';
        process.env['PUBLIC_ORIGIN'] = 'http://localhost:3000';
        process.env['DATABASE_URL'] = 'postgres://user:pass@localhost:5432/manifold_dev';
        process.env['ENC_KEYS'] = '{"v1":"DEV_ONLY_REPLACE_ME_base64_32_bytes=="}';
        process.env['ENC_CURRENT_VERSION'] = 'v1';
        process.env['SESSION_SECRET'] = '12345678901234567890123456789012';
        process.env['ADMIN_PASSWORD_HASH'] = '$argon2id$v=19$m=65536,t=3,p=4$REPLACE_ME';
        loadConfig();
        server = await buildServer();
        await server.ready();
    });
    it('generates a unique x-request-id header when none is provided', async () => {
        const res = await server.inject({
            method: 'GET',
            url: '/health/live',
        });
        expect(res.statusCode).toBe(200);
        const reqId = res.headers['x-request-id'];
        expect(reqId).toBeDefined();
        expect(typeof reqId).toBe('string');
        expect(reqId.length).toBeGreaterThan(10);
    });
    it('preserves and echoes client-provided x-request-id', async () => {
        const customId = 'client-req-abc-123';
        const res = await server.inject({
            method: 'GET',
            url: '/health/live',
            headers: {
                'x-request-id': customId,
            },
        });
        expect(res.statusCode).toBe(200);
        expect(res.headers['x-request-id']).toBe(customId);
    });
    it('discards overly long x-request-id (>128 chars) and assigns a new one', async () => {
        const overlyLongId = 'a'.repeat(200);
        const res = await server.inject({
            method: 'GET',
            url: '/health/live',
            headers: {
                'x-request-id': overlyLongId,
            },
        });
        expect(res.statusCode).toBe(200);
        expect(res.headers['x-request-id']).not.toBe(overlyLongId);
        expect(typeof res.headers['x-request-id']).toBe('string');
    });
});
//# sourceMappingURL=request-id.test.js.map