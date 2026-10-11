import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { closeDb, initDb } from '../src/db/client.js';
import { buildServer } from '../src/server.js';
import { createSessionToken, SESSION_COOKIE_NAME } from '../src/services/admin-auth.js';
import { defaultInFlightRegistry } from '../src/services/in-flight-registry.js';
import { setSnapshotManager, SnapshotManager } from '../src/snapshot/index.js';

describe('Phase 5: Admin API CRUD Endpoints (§6.12, Tasks 5.2, 5.3)', () => {
  let server: Awaited<ReturnType<typeof buildServer>>;
  let sessionCookie: string;
  const testOrigin = 'http://localhost:3000';

  beforeAll(async () => {
    const config = loadConfig();
    initDb({ config });

    const token = createSessionToken(config.SESSION_SECRET);
    sessionCookie = `${SESSION_COOKIE_NAME}=${token}`;

    const snapshotManager = new SnapshotManager({ db: initDb({ config }).db, config });
    setSnapshotManager(snapshotManager);
    await snapshotManager.refresh();

    server = await buildServer();
  });

  afterAll(async () => {
    await server.close();
    await closeDb();
  });

  // -------------------------------------------------------------------------
  // Auth & CSRF Protection (§6.10, §6.12, Rule R-10)
  // -------------------------------------------------------------------------

  it('rejects unauthenticated requests to protected admin endpoints with 401', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/admin/providers',
    });
    expect(res.statusCode).toBe(401);
    const body = res.json();
    expect(body.error.code).toBe(ErrorCode.UNAUTHORIZED);
  });

  it('rejects state-changing admin requests from unauthorized origins with 403', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/api/admin/providers',
      headers: {
        cookie: sessionCookie,
        origin: 'https://malicious-attacker.com',
      },
      payload: {
        provider: 'openai',
        label: 'test',
        apiKey: 'sk-test',
      },
    });
    expect(res.statusCode).toBe(403);
    const body = res.json();
    expect(body.error.code).toBe(ErrorCode.FORBIDDEN);
  });

  // -------------------------------------------------------------------------
  // Provider Presets (§6.12)
  // -------------------------------------------------------------------------

  it('GET /api/admin/provider-presets returns known presets', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/admin/provider-presets',
      headers: { cookie: sessionCookie },
    });
    expect(res.statusCode).toBe(200);
    const presets = res.json();
    expect(Array.isArray(presets)).toBe(true);
    const openaiPreset = presets.find((p: any) => p.id === 'openai');
    expect(openaiPreset).toBeDefined();
    expect(openaiPreset.baseUrl).toBe('https://api.openai.com/v1');
  });

  // -------------------------------------------------------------------------
  // Provider Accounts CRUD (§6.12, Task 5.3, Rule R-6)
  // -------------------------------------------------------------------------

  const testAccountId = `test-acc-${crypto.randomUUID().slice(0, 8)}`;

  it('POST /api/admin/providers creates account with encrypted credentials and no secret leak', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/api/admin/providers',
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        id: testAccountId,
        provider: 'openai',
        label: 'Integration Test Account',
        apiKey: 'sk-test-secret-key-12345',
        priority: 10,
        enabled: true,
      },
    });

    expect(res.statusCode).toBe(201);
    const account = res.json();
    expect(account.id).toBe(testAccountId);
    expect(account.provider).toBe('openai');
    expect(account.label).toBe('Integration Test Account');
    expect(account.priority).toBe(10);
    // Rule R-6: Plaintext credentials and cipher buffers are NEVER returned in API responses
    expect((account as any).apiKey).toBeUndefined();
    expect((account as any).credentialsEnc).toBeUndefined();
  });

  it('GET /api/admin/providers returns accounts list without credentials', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/admin/providers',
      headers: { cookie: sessionCookie },
    });

    expect(res.statusCode).toBe(200);
    const list = res.json();
    expect(Array.isArray(list)).toBe(true);
    const found = list.find((a: any) => a.id === testAccountId);
    expect(found).toBeDefined();
    expect(found.apiKey).toBeUndefined();
    expect(found.credentialsEnc).toBeUndefined();
  });

  it('PATCH /api/admin/providers/:id updates account attributes', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/api/admin/providers/${testAccountId}`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        label: 'Updated Test Label',
        priority: 25,
      },
    });

    expect(res.statusCode).toBe(200);
    const updated = res.json();
    expect(updated.label).toBe('Updated Test Label');
    expect(updated.priority).toBe(25);
  });

  it('DELETE /api/admin/providers/:id removes account', async () => {
    const res = await server.inject({
      method: 'DELETE',
      url: `/api/admin/providers/${testAccountId}`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ok');
  });

  // -------------------------------------------------------------------------
  // Models CRUD (§6.12, Task 5.2)
  // -------------------------------------------------------------------------

  const testModelId = `openai/test-model-${crypto.randomUUID().slice(0, 8)}`;

  it('POST /api/admin/models creates model and GET /api/admin/models lists it', async () => {
    const createRes = await server.inject({
      method: 'POST',
      url: '/api/admin/models',
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        id: testModelId,
        provider: 'openai',
        modelId: 'test-model',
        displayName: 'Test Model Display',
        contextLimit: 128000,
        capabilities: {
          chat: true,
          stream: true,
          tools: true,
          vision: false,
        },
        enabled: true,
      },
    });

    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.id).toBe(testModelId);

    const listRes = await server.inject({
      method: 'GET',
      url: '/api/admin/models',
      headers: { cookie: sessionCookie },
    });

    expect(listRes.statusCode).toBe(200);
    const models = listRes.json();
    const found = models.find((m: any) => m.id === testModelId);
    expect(found).toBeDefined();
    expect(found.displayName).toBe('Test Model Display');
  });

  it('PATCH /api/admin/models/:id updates model and DELETE /api/admin/models/:id removes it', async () => {
    const patchRes = await server.inject({
      method: 'PATCH',
      url: `/api/admin/models/${testModelId}`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        displayName: 'Renamed Model',
      },
    });

    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().displayName).toBe('Renamed Model');

    const deleteRes = await server.inject({
      method: 'DELETE',
      url: `/api/admin/models/${testModelId}`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
    });

    expect(deleteRes.statusCode).toBe(200);
    expect(deleteRes.json().status).toBe('ok');
  });

  // -------------------------------------------------------------------------
  // Combos CRUD & Atomic Reorder (§6.12, Task 5.2)
  // -------------------------------------------------------------------------

  const testComboId = `test-combo-${crypto.randomUUID().slice(0, 8)}`;
  const testComboName = `combo-${crypto.randomUUID().slice(0, 8)}`;

  it('POST /api/admin/combos creates combo with candidates and PUT /api/admin/combos/:id/candidates reorders', async () => {
    const createRes = await server.inject({
      method: 'POST',
      url: '/api/admin/combos',
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        id: testComboId,
        name: testComboName,
        description: 'Test combo description',
        enabled: true,
        policy: {
          maxAttempts: 3,
          deadlineMs: 60000,
          ttftTimeoutMs: 15000,
          allowFallback: true,
          requiredCapabilities: ['chat'],
          allowUnknownCapabilities: true,
        },
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o' },
          { provider: 'groq', modelId: 'llama-3.3-70b-versatile' },
        ],
      },
    });

    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.name).toBe(testComboName);
    expect(created.candidates.length).toBe(2);

    // Atomic candidate reorder
    const reorderRes = await server.inject({
      method: 'PUT',
      url: `/api/admin/combos/${testComboId}/candidates`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        candidates: [
          { provider: 'groq', modelId: 'llama-3.3-70b-versatile' },
          { provider: 'openai', modelId: 'gpt-4o' },
        ],
      },
    });

    expect(reorderRes.statusCode).toBe(200);
    const reordered = reorderRes.json();
    expect(reordered.candidates[0].provider).toBe('groq');
    expect(reordered.candidates[1].provider).toBe('openai');

    // Cleanup combo
    const deleteRes = await server.inject({
      method: 'DELETE',
      url: `/api/admin/combos/${testComboId}`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
    });
    expect(deleteRes.statusCode).toBe(200);
  });

  // -------------------------------------------------------------------------
  // Gateway Keys CRUD & Revocation (§6.9, §6.12, Task 5.2)
  // -------------------------------------------------------------------------

  let createdKeyId = '';

  it('POST /api/admin/keys creates key, returns rawKey once, and GET /api/admin/keys hides hash', async () => {
    const createRes = await server.inject({
      method: 'POST',
      url: '/api/admin/keys',
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
      payload: {
        label: 'Admin API Test Key',
        scope: { allowedCombos: ['default'] },
      },
    });

    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.rawKey).toMatch(/^gw_dev_/);
    expect(created.key.label).toBe('Admin API Test Key');
    expect((created.key as any).keyHash).toBeUndefined();

    createdKeyId = created.key.id;

    const listRes = await server.inject({
      method: 'GET',
      url: '/api/admin/keys',
      headers: { cookie: sessionCookie },
    });

    expect(listRes.statusCode).toBe(200);
    const keys = listRes.json();
    const found = keys.find((k: any) => k.id === createdKeyId);
    expect(found).toBeDefined();
    expect(found.keyHash).toBeUndefined();
  });

  it('POST /api/admin/keys/:id/revoke revokes key immediately and aborts active requests', async () => {
    // Register a simulated active in-flight request
    const dummyController = new AbortController();
    defaultInFlightRegistry.register(createdKeyId, dummyController);
    expect(defaultInFlightRegistry.getCount(createdKeyId)).toBe(1);

    const revokeRes = await server.inject({
      method: 'POST',
      url: `/api/admin/keys/${createdKeyId}/revoke`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
    });

    expect(revokeRes.statusCode).toBe(200);
    const body = revokeRes.json();
    expect(body.status).toBe('ok');
    expect(body.key.revokedAt).toBeDefined();
    expect(body.abortedRequests).toBe(1);
    expect(dummyController.signal.aborted).toBe(true);

    // Cleanup key
    await server.inject({
      method: 'DELETE',
      url: `/api/admin/keys/${createdKeyId}`,
      headers: {
        cookie: sessionCookie,
        origin: testOrigin,
      },
    });
  });

  // -------------------------------------------------------------------------
  // Settings & Usage (§6.12, Task 5.2)
  // -------------------------------------------------------------------------

  it('GET /api/admin/settings returns environment and config_version', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/admin/settings',
      headers: { cookie: sessionCookie },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.environment).toBe('dev');
    expect(typeof body.config_version).toBe('number');
  });

  it('GET /api/admin/usage and GET /api/admin/usage/summary return valid structures', async () => {
    const usageRes = await server.inject({
      method: 'GET',
      url: '/api/admin/usage?limit=10',
      headers: { cookie: sessionCookie },
    });

    expect(usageRes.statusCode).toBe(200);
    const usageBody = usageRes.json();
    expect(Array.isArray(usageBody.items)).toBe(true);

    const summaryRes = await server.inject({
      method: 'GET',
      url: '/api/admin/usage/summary',
      headers: { cookie: sessionCookie },
    });

    expect(summaryRes.statusCode).toBe(200);
    const summaryBody = summaryRes.json();
    expect(typeof summaryBody.totalRequests).toBe('number');
    expect(typeof summaryBody.errorRate).toBe('number');
  });
});
