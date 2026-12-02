import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/index.js';
import { closeDb, initDb } from '../src/db/client.js';
import { buildServer } from '../src/server.js';
import { createSessionToken, SESSION_COOKIE_NAME } from '../src/services/admin-auth.js';
import { setSnapshotManager, SnapshotManager } from '../src/snapshot/index.js';

describe('Combo Benchmark Discovery & Rearranging API Endpoints', () => {
  let server: Awaited<ReturnType<typeof buildServer>>;
  let sessionCookie: string;
  const testOrigin = 'http://localhost:3000';
  const testComboId = `test-combo-disc-${crypto.randomUUID().slice(0, 8)}`;
  const testComboName = `combo-disc-${crypto.randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    const config = loadConfig();
    initDb({ config });

    const token = createSessionToken(config.SESSION_SECRET);
    sessionCookie = `${SESSION_COOKIE_NAME}=${token}`;

    const snapshotManager = new SnapshotManager({ db: initDb({ config }).db, config });
    setSnapshotManager(snapshotManager);
    await snapshotManager.refresh();

    server = await buildServer();

    // Create a test combo with 2 candidates
    await server.inject({
      method: 'POST',
      url: '/api/admin/combos',
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        id: testComboId,
        name: testComboName,
        description: 'Test combo for benchmark discovery',
        enabled: true,
        strategy: 'fallback',
        policy: {
          maxAttempts: 3,
          deadlineMs: 60000,
          ttftTimeoutMs: 15000,
          allowFallback: true,
          requiredCapabilities: ['chat'],
          allowUnknownCapabilities: true,
        },
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o-mini' },
          { provider: 'anthropic', modelId: 'claude-3-5-haiku' },
        ],
      },
    });
  }, 30_000);

  afterAll(async () => {
    if (server) {
      await server.inject({
        method: 'DELETE',
        url: `/api/admin/combos/${testComboId}`,
        headers: {
          cookie: sessionCookie,
          origin: testOrigin,
        },
      });
      await server.close();
    }
    await closeDb();
  }, 30_000);

  it('GET /api/admin/benchmarks/leaderboard returns full curated benchmark catalog', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/admin/benchmarks/leaderboard',
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.models)).toBe(true);
    expect(body.models.length).toBeGreaterThan(10);
    const gpt4o = body.models.find((m: any) => m.modelId === 'gpt-4o');
    expect(gpt4o).toBeDefined();
    expect(gpt4o.arenaElo).toBeGreaterThan(1300);
  });

  it('GET /api/admin/combos/:id/discover-models recommends free and higher-benchmark models', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/admin/combos/${testComboId}/discover-models`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.comboId).toBe(testComboId);
    expect(body.currentCandidatesCount).toBe(2);
    expect(Array.isArray(body.recommendations)).toBe(true);
    expect(body.recommendations.length).toBeGreaterThan(0);
    expect(Array.isArray(body.topFreeModels)).toBe(true);
    expect(Array.isArray(body.topBenchmarkModels)).toBe(true);

    const firstRec = body.recommendations[0];
    expect(firstRec.arenaElo).toBeDefined();
    expect(firstRec.reason).toBeDefined();
    expect(Array.isArray(firstRec.tags)).toBe(true);
  });

  it('POST /api/admin/combos/:id/auto-add adds recommended models to combo without duplicates', async () => {
    const addRes = await server.inject({
      method: 'POST',
      url: `/api/admin/combos/${testComboId}/auto-add`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        models: [
          { provider: 'google', modelId: 'gemini-2.0-flash-exp' },
        ],
      },
    });

    expect(addRes.statusCode).toBe(200);
    const addBody = addRes.json();
    expect(addBody.addedCount).toBe(1);
    expect(addBody.combo.candidates.some((c: any) => c.modelId === 'gemini-2.0-flash-exp')).toBe(true);

    // Adding same model again should not duplicate
    const dupeRes = await server.inject({
      method: 'POST',
      url: `/api/admin/combos/${testComboId}/auto-add`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        models: [
          { provider: 'google', modelId: 'gemini-2.0-flash-exp' },
        ],
      },
    });

    expect(dupeRes.statusCode).toBe(200);
    expect(dupeRes.json().addedCount).toBe(0);
  });

  it('POST /api/admin/combos/:id/rearrange reorganizes combo candidates by benchmark criteria', async () => {
    const res = await server.inject({
      method: 'POST',
      url: `/api/admin/combos/${testComboId}/rearrange`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        criterion: 'highest_benchmark',
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.criterion).toBe('highest_benchmark');
    expect(body.candidates.length).toBeGreaterThanOrEqual(2);
    // Highest benchmark model should be position 1 (e.g. gemini-2.0-flash-exp with Elo 1340 vs gpt-4o-mini Elo 1272)
    expect(body.candidates[0].modelId).toBe('gemini-2.0-flash-exp');
  });
});
