import { describe, it, expect, beforeAll } from 'vitest';
import { GatewayErrorResponseSchema, ErrorCode } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { buildServer } from '../src/server.js';
describe('Global Error Handler', () => {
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
    it('formats 404 unsupported endpoint into normalized OpenAI shape', async () => {
        const res = await server.inject({
            method: 'GET',
            url: '/v1/non_existent_endpoint',
        });
        expect(res.statusCode).toBe(404);
        const body = GatewayErrorResponseSchema.parse(JSON.parse(res.body));
        expect(body.error.code).toBe(ErrorCode.UNSUPPORTED_ENDPOINT);
        expect(body.request_id).toBe(res.headers['x-request-id']);
    });
    it('explicitly rejects unimplemented /v1 routes with 404 unsupported_endpoint', async () => {
        const res = await server.inject({
            method: 'POST',
            url: '/v1/embeddings',
            payload: { input: 'hello' },
        });
        expect(res.statusCode).toBe(404);
        const body = GatewayErrorResponseSchema.parse(JSON.parse(res.body));
        expect(body.error.code).toBe(ErrorCode.UNSUPPORTED_ENDPOINT);
        expect(body.error.message).toContain('/v1/embeddings is not supported');
    });
    it('rejects unconfigured /v1 routes with 503 config_unavailable when not ready', async () => {
        const res = await server.inject({
            method: 'GET',
            url: '/v1/models',
        });
        // In Phase 1, the health tracker is not ready by default, so it returns 503 config_unavailable
        expect(res.statusCode).toBe(503);
        const body = GatewayErrorResponseSchema.parse(JSON.parse(res.body));
        expect(body.error.code).toBe(ErrorCode.CONFIG_UNAVAILABLE);
        expect(res.headers['retry-after']).toBe('5');
    });
    it('rejects admin routes in Phase 1 before auth is implemented (Rule R-10)', async () => {
        const res = await server.inject({
            method: 'GET',
            url: '/api/admin/overview',
        });
        expect(res.statusCode).toBe(404);
        const body = GatewayErrorResponseSchema.parse(JSON.parse(res.body));
        expect(body.error.code).toBe(ErrorCode.UNSUPPORTED_ENDPOINT);
    });
});
//# sourceMappingURL=error-handler.test.js.map