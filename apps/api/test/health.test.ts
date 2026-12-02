import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { HealthLiveResponseSchema, HealthReadyResponseSchema } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { buildServer } from '../src/server.js';
import { healthTracker } from '../src/observability/index.js';

describe('Health endpoints', () => {
  let server: Awaited<ReturnType<typeof buildServer>>;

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

  beforeEach(() => {
    healthTracker.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('GET /health/live', () => {
    it('always returns 200 ok for platform liveness check (FR-11.1)', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/health/live',
      });

      expect(res.statusCode).toBe(200);
      const body = HealthLiveResponseSchema.parse(JSON.parse(res.body));
      expect(body.status).toBe('ok');
    });

    it('returns 200 even when snapshot is not loaded or db is down', async () => {
      healthTracker.reset();
      const res = await server.inject({
        method: 'GET',
        url: '/health/live',
      });

      expect(res.statusCode).toBe(200);
      const body = HealthLiveResponseSchema.parse(JSON.parse(res.body));
      expect(body.status).toBe('ok');
    });
  });

  describe('GET /health/ready', () => {
    it('returns 503 snapshot_not_loaded when snapshot is not yet loaded', async () => {
      healthTracker.reset();
      const res = await server.inject({
        method: 'GET',
        url: '/health/ready',
      });

      expect(res.statusCode).toBe(503);
      const body = HealthReadyResponseSchema.parse(JSON.parse(res.body));
      expect(body.status).toBe('not_ready');
      expect(body.reason).toBe('snapshot_not_loaded');
    });

    it('returns 503 db_never_connected when snapshot loaded but no DB success recorded', async () => {
      healthTracker.reset();
      healthTracker.markSnapshotLoaded();

      const res = await server.inject({
        method: 'GET',
        url: '/health/ready',
      });

      expect(res.statusCode).toBe(503);
      const body = HealthReadyResponseSchema.parse(JSON.parse(res.body));
      expect(body.status).toBe('not_ready');
      expect(body.reason).toBe('db_never_connected');
    });

    it('returns 200 ok when snapshot is loaded and DB recently succeeded (FR-11.2)', async () => {
      healthTracker.reset();
      healthTracker.markSnapshotLoaded();
      healthTracker.markDbSuccess();

      const res = await server.inject({
        method: 'GET',
        url: '/health/ready',
      });

      expect(res.statusCode).toBe(200);
      const body = HealthReadyResponseSchema.parse(JSON.parse(res.body));
      expect(body.status).toBe('ok');
      expect(body.config_stale).toBe(false);
      expect(typeof body.snapshot_age_ms).toBe('number');
    });

    it('returns 200 with config_stale true when snapshot is marked stale', async () => {
      healthTracker.reset();
      healthTracker.markSnapshotLoaded();
      healthTracker.markDbSuccess();
      healthTracker.markSnapshotStale();

      const res = await server.inject({
        method: 'GET',
        url: '/health/ready',
      });

      expect(res.statusCode).toBe(200);
      const body = HealthReadyResponseSchema.parse(JSON.parse(res.body));
      expect(body.status).toBe('ok');
      expect(body.config_stale).toBe(true);
    });

    it('returns 503 bootstrap_required when DB needs bootstrapping', async () => {
      healthTracker.reset();
      healthTracker.markBootstrapRequired();

      const res = await server.inject({
        method: 'GET',
        url: '/health/ready',
      });

      expect(res.statusCode).toBe(503);
      const body = HealthReadyResponseSchema.parse(JSON.parse(res.body));
      expect(body.status).toBe('not_ready');
      expect(body.reason).toBe('bootstrap_required');
    });

    it('stays 200 ok across a 1-hour idle window when DB recency threshold matches 1-hour refresh', async () => {
      const baseNow = 1_700_000_000_000;
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow);
      healthTracker.markSnapshotLoaded();
      healthTracker.markDbSuccess();
      healthTracker.setDbRecencyThresholdMs(3_600_000 * 2 + 60_000);

      // Advance 61 minutes (would have failed under the old 120s threshold)
      nowSpy.mockReturnValue(baseNow + 61 * 60_000);

      const res = await server.inject({
        method: 'GET',
        url: '/health/ready',
      });

      expect(res.statusCode).toBe(200);
      const body = HealthReadyResponseSchema.parse(JSON.parse(res.body));
      expect(body.status).toBe('ok');
    });
  });
});
