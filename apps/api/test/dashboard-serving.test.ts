import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/index.js';
import { closeDb, initDb } from '../src/db/client.js';
import { healthTracker } from '../src/observability/index.js';
import { buildServer } from '../src/server.js';
import { setSnapshotManager, SnapshotManager } from '../src/snapshot/index.js';

describe('Phase 5: Dashboard Static Serving & CSP Security Suite (§6.12, Task 5.10)', () => {
  let server: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    const config = loadConfig();
    initDb({ config });

    const mockManager = {
      getSnapshot: () => ({
        version: 1,
        loadedAt: new Date(),
        stale: false,
        staleSince: null,
        settings: { environment: 'dev' },
        accounts: new Map(),
        models: new Map(),
        combos: new Map(),
        apiKeys: new Map(),
      }),
      getSnapshotAgeMs: () => 100,
      refresh: async () => ({}),
      patchKeyRevoked: () => {},
      startPeriodicRefresh: () => {},
      stopPeriodicRefresh: () => {},
    } as unknown as SnapshotManager;

    setSnapshotManager(mockManager);
    healthTracker.markSnapshotLoaded();
    healthTracker.markDbSuccess();

    server = await buildServer();
  });

  afterAll(async () => {
    await server.close();
    await closeDb();
  });

  it('serves dashboard index.html at root GET /', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/',
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('<div id="root"></div>');
    expect(res.body).toContain('Manifold');
  });

  it('serves strict CSP and security headers on dashboard responses', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/',
    });

    expect(res.statusCode).toBe(200);
    const csp = res.headers['content-security-policy'];
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");

    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('falls back to index.html for non-API client routes (SPA routing)', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/providers',
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('<div id="root"></div>');
  });
});
