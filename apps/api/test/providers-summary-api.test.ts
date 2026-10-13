import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/index.js';
import { closeDb, initDb } from '../src/db/client.js';
import { accountsRepo, modelsRepo, providerSettingsRepo } from '../src/db/repositories.js';
import { OpenAICompatAdapter } from '../src/providers/openai-compat-adapter.js';
import { PRESETS } from '../src/providers/presets.js';
import { buildServer } from '../src/server.js';
import { createSessionToken, SESSION_COOKIE_NAME } from '../src/services/admin-auth.js';
import { setSnapshotManager, SnapshotManager } from '../src/snapshot/index.js';

describe('Phase 9A: Providers Metadata, Summary APIs, and Status Model', () => {
  let server: Awaited<ReturnType<typeof buildServer>>;
  let sessionCookie: string;
  const testOrigin = 'http://localhost:3000';
  const adapter = new OpenAICompatAdapter();

  beforeAll(async () => {
    const config = loadConfig();
    const { db } = initDb({ config });

    const token = createSessionToken(config.SESSION_SECRET);
    sessionCookie = `${SESSION_COOKIE_NAME}=${token}`;

    const snapshotManager = new SnapshotManager({ db, config });
    setSnapshotManager(snapshotManager);
    await snapshotManager.refresh();

    server = await buildServer();
  });

  afterAll(async () => {
    if (server) await server.close();
    await closeDb();
  });

  describe('9A.1 & 9A.2: Provider Presets and Metadata', () => {
    it('GET /api/admin/provider-presets returns presets with Cache-Control header and metadata fields', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/api/admin/provider-presets',
        headers: { cookie: sessionCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('public, max-age=300');

      const presets = res.json();
      expect(Array.isArray(presets)).toBe(true);
      expect(presets.length).toBeGreaterThanOrEqual(18);

      const openai = presets.find((p: any) => p.id === 'openai');
      expect(openai).toBeDefined();
      expect(openai.category).toBe('api_key');
      expect(openai.authType).toBe('api_key');
      expect(openai.endpoints).toContain('chat');
      expect(Array.isArray(openai.credentialFields)).toBe(true);
      expect(openai.credentialFields[0].key).toBe('apiKey');
      expect(Array.isArray(openai.notices)).toBe(true);
      expect(openai.docsUrl).toBeDefined();
    });
  });

  describe('9A.3: Providers Summary Endpoint', () => {
    it('GET /api/admin/providers/summary aggregates stats and connection statuses in a single call', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/api/admin/providers/summary',
        headers: { cookie: sessionCookie },
      });
      expect(res.statusCode).toBe(200);
      const data = res.json();

      expect(data.providers).toBeDefined();
      expect(data.categories).toBeDefined();
      expect(data.stats).toBeDefined();

      expect(data.stats.totalPresets).toBe(Object.keys(PRESETS).length);
      expect(data.stats.categoryCounts.api_key).toBeDefined();
      expect(data.stats.categoryCounts.local).toBeDefined();
      expect(data.stats.tagCounts.free_tier).toBeDefined();

      const openaiSummary = data.providers.find((p: any) => p.id === 'openai');
      expect(openaiSummary).toBeDefined();
      expect(openaiSummary.name).toBe('OpenAI');
      expect(['not_configured', 'connected', 'disabled', 'error']).toContain(openaiSummary.status);
    });
  });

  describe('9A.3: Bounded Model Search', () => {
    it('GET /api/admin/models/search?q= finds models by name and includes matching providers', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/api/admin/models/search?q=gpt-4o',
        headers: { cookie: sessionCookie },
      });
      expect(res.statusCode).toBe(200);
      const data = res.json();

      expect(data.query).toBe('gpt-4o');
      expect(Array.isArray(data.models)).toBe(true);
      expect(data.matchingProviders).toContain('openai');
      expect(data.models.some((m: any) => m.modelId.includes('gpt-4o'))).toBe(true);
    });

    it('returns empty list when search query is shorter than 2 characters', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/api/admin/models/search?q=a',
        headers: { cookie: sessionCookie },
      });
      expect(res.statusCode).toBe(200);
      const data = res.json();
      expect(data.models).toEqual([]);
    });
  });

  describe('9A.5: Status Model & Error Classification', () => {
    it('classifies 402 and quota-exceeded responses as quota_exhausted (non-retryable)', () => {
      const err1 = adapter.classifyError(new Error('You have exceeded your current quota'), 429, 'insufficient_quota');
      expect(err1.category).toBe('quota_exhausted');
      expect(err1.retryable).toBe(false);

      const err2 = adapter.classifyError(new Error('Out of credits'), 402);
      expect(err2.category).toBe('quota_exhausted');
      expect(err2.retryable).toBe(false);
    });

    it('classifies token revocation and expiry responses as needs_reauth', () => {
      const err = adapter.classifyError(new Error('invalid_grant: token_expired'), 401);
      expect(err.category).toBe('needs_reauth');
      expect(err.retryable).toBe(false);
    });
  });

  describe('Priority Reordering and Settings', () => {
    const testPreset = 'openai';
    let accountId1: string;
    let accountId2: string;

    beforeAll(async () => {
      accountId1 = `test-acc-reord-1-${crypto.randomUUID().slice(0, 6)}`;
      accountId2 = `test-acc-reord-2-${crypto.randomUUID().slice(0, 6)}`;

      await server.inject({
        method: 'POST',
        url: '/api/admin/providers',
        headers: { cookie: sessionCookie, origin: testOrigin },
        payload: {
          id: accountId1,
          provider: testPreset,
          label: 'Reorder Test 1',
          apiKey: 'sk-test-123456789',
          priority: 0,
        },
      });

      await server.inject({
        method: 'POST',
        url: '/api/admin/providers',
        headers: { cookie: sessionCookie, origin: testOrigin },
        payload: {
          id: accountId2,
          provider: testPreset,
          label: 'Reorder Test 2',
          apiKey: 'sk-test-987654321',
          priority: 1,
        },
      });
    });

    afterAll(async () => {
      await server.inject({
        method: 'DELETE',
        url: `/api/admin/providers/${accountId1}`,
        headers: { cookie: sessionCookie, origin: testOrigin },
      });
      await server.inject({
        method: 'DELETE',
        url: `/api/admin/providers/${accountId2}`,
        headers: { cookie: sessionCookie, origin: testOrigin },
      });
    });

    it('PUT /api/admin/providers/:preset/accounts/order atomically reorders priorities', async () => {
      const res = await server.inject({
        method: 'PUT',
        url: `/api/admin/providers/${testPreset}/accounts/order`,
        headers: { cookie: sessionCookie, origin: testOrigin },
        payload: {
          accountIds: [accountId2, accountId1],
        },
      });
      expect(res.statusCode).toBe(200);
      const reordered = res.json();
      const a2 = reordered.find((a: any) => a.id === accountId2);
      const a1 = reordered.find((a: any) => a.id === accountId1);
      expect(a2.priority).toBe(0);
      expect(a1.priority).toBe(1);
    });

    it('GET & PATCH /api/admin/providers/:preset/settings stores and retrieves auto-sync settings', async () => {
      const patchRes = await server.inject({
        method: 'PATCH',
        url: `/api/admin/providers/${testPreset}/settings`,
        headers: { cookie: sessionCookie, origin: testOrigin },
        payload: {
          autoFetchModels: true,
          autoSyncModels: true,
          autoHideFailedModels: true,
        },
      });
      expect(patchRes.statusCode).toBe(200);
      const patched = patchRes.json();
      expect(patched.autoFetchModels).toBe(true);
      expect(patched.autoSyncModels).toBe(true);

      const getRes = await server.inject({
        method: 'GET',
        url: `/api/admin/providers/${testPreset}/settings`,
        headers: { cookie: sessionCookie },
      });
      expect(getRes.statusCode).toBe(200);
      const fetched = getRes.json();
      expect(fetched.autoFetchModels).toBe(true);
    });
  });

  describe('Custom Model and Collision Check (Task 9D.5)', () => {
    it('POST /api/admin/models/custom registers a custom model with CUSTOM tag', async () => {
      const customId = `custom-model-${crypto.randomUUID().slice(0, 6)}`;
      const res = await server.inject({
        method: 'POST',
        url: '/api/admin/models/custom',
        headers: { cookie: sessionCookie, origin: testOrigin },
        payload: {
          provider: 'openai',
          modelId: customId,
          displayName: 'My Fine-Tuned Model',
          endpoints: ['chat'],
          vision: true,
        },
      });
      expect(res.statusCode).toBe(201);
      const created = res.json();
      expect(created.source).toBe('custom');
      expect(created.capabilities.vision).toBe(true);

      // Clean up
      await server.inject({
        method: 'DELETE',
        url: `/api/admin/models/openai/${customId}`,
        headers: { cookie: sessionCookie, origin: testOrigin },
      });
    });
  });
});
