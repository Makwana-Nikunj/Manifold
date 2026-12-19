import { createFakeUpstreamServer } from '@manifold/fake-upstream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Secret } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { healthTracker } from '../src/observability/index.js';
import { PRESETS } from '../src/providers/presets.js';
import { buildServer } from '../src/server.js';
import { generateGatewayKey } from '../src/services/key-service.js';
import { defaultHealthState } from '../src/services/router.js';
import { setSnapshotManager, SnapshotManager } from '../src/snapshot/index.js';
import type { ConfigSnapshot } from '../src/snapshot/manager.js';

describe('Phase 4: Multi-Provider Combos, Routing & Fallback Suite', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let defaultKey: ReturnType<typeof generateGatewayKey>;
  let scopedKey: ReturnType<typeof generateGatewayKey>;

  const OPENAI_KEY = 'mock-openai-account-key';
  const OPENAI_KEY_2 = 'mock-openai-2-key';
  const GROQ_KEY = 'mock-groq-account-key';

  beforeAll(async () => {
    // 1. Start fake upstream server
    fakeUpstream = await createFakeUpstreamServer();

    // 2. Point presets to fake upstream
    PRESETS['openai']!.baseUrl = fakeUpstream.url;
    PRESETS['groq']!.baseUrl = fakeUpstream.url;
    PRESETS['fake-upstream']!.baseUrl = fakeUpstream.url;

    // 3. Create gateway keys
    defaultKey = generateGatewayKey('dev', 'unrestricted-client');
    scopedKey = generateGatewayKey('dev', 'scoped-client');

    const mockSnapshot: ConfigSnapshot = {
      version: 1,
      loadedAt: new Date(),
      stale: false,
      staleSince: null,
      settings: { environment: 'dev' },
      accounts: new Map([
        [
          'acc_openai',
          {
            id: 'acc_openai',
            provider: 'openai',
            label: 'OpenAI Account',
            credentials: Secret.from(OPENAI_KEY),
            encKeyVersion: 'v1',
            priority: 1,
            enabled: true,
            status: 'active',
            lastCheckedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        [
          'acc_groq',
          {
            id: 'acc_groq',
            provider: 'groq',
            label: 'Groq Account',
            credentials: Secret.from(GROQ_KEY),
            encKeyVersion: 'v1',
            priority: 2,
            enabled: true,
            status: 'active',
            lastCheckedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        [
          'acc_openai_2',
          {
            id: 'acc_openai_2',
            provider: 'openai',
            label: 'OpenAI Account 2',
            credentials: Secret.from(OPENAI_KEY_2),
            encKeyVersion: 'v1',
            priority: 2,
            enabled: true,
            status: 'active',
            lastCheckedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      ]),
      models: new Map([
        [
          'openai/gpt-4o',
          {
            id: 'm_gpt4o',
            provider: 'openai',
            modelId: 'gpt-4o',
            displayName: 'GPT-4o',
            contextLimit: 128000,
            maxOutputTokens: null,
            capabilities: { chat: true, stream: true, tools: true, vision: true },
            priceInputPerMtok: null,
            priceOutputPerMtok: null,
            priceCurrency: 'USD',
            priceSource: null,
            priceUpdatedAt: null,
            enabled: true,
            source: 'manual',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        [
          'groq/llama-3.3-70b-versatile',
          {
            id: 'm_llama',
            provider: 'groq',
            modelId: 'llama-3.3-70b-versatile',
            displayName: 'Llama 3.3',
            contextLimit: 128000,
            maxOutputTokens: null,
            capabilities: { chat: true, stream: true, tools: true, vision: false },
            priceInputPerMtok: null,
            priceOutputPerMtok: null,
            priceCurrency: 'USD',
            priceSource: null,
            priceUpdatedAt: null,
            enabled: true,
            source: 'manual',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      ]),
      combos: new Map([
        [
          'fallback-combo',
          {
            id: 'cb_fallback',
            name: 'fallback-combo',
            description: 'OpenAI primary with Groq secondary fallback',
            enabled: true,
            strategy: 'fallback',
            strategyConfig: null,
            budget: null,
            schemaVersion: 1,
            policy: {
              maxAttempts: 2,
              deadlineMs: 30000,
              ttftTimeoutMs: 5000,
              allowFallback: true,
              requiredCapabilities: ['chat'],
              allowUnknownCapabilities: false,
            },
            createdAt: new Date(),
            updatedAt: new Date(),
            candidates: [
              {
                id: 'cand_1',
                comboId: 'cb_fallback',
                group: 'main',
                position: 0,
                provider: 'openai',
                modelId: 'gpt-4o',
                weight: null,
                accountAllowlist: ['acc_openai'],
                settings: null,
              },
              {
                id: 'cand_2',
                comboId: 'cb_fallback',
                group: 'main',
                position: 1,
                provider: 'groq',
                modelId: 'llama-3.3-70b-versatile',
                weight: null,
                accountAllowlist: ['acc_groq'],
                settings: null,
              },
            ],
          },
        ],
      ]),
      apiKeys: new Map([
        [
          defaultKey.id,
          {
            id: defaultKey.id,
            label: defaultKey.label,
            keyHash: defaultKey.keyHash,
            scope: null,
            createdAt: new Date(),
            lastUsedAt: null,
            expiresAt: null,
            revokedAt: null,
          },
        ],
        [
          scopedKey.id,
          {
            id: scopedKey.id,
            label: scopedKey.label,
            keyHash: scopedKey.keyHash,
            scope: { allowedCombos: ['fallback-combo'], allowedModels: [] },
            createdAt: new Date(),
            lastUsedAt: null,
            expiresAt: null,
            revokedAt: null,
          },
        ],
      ]),
    };

    const mockManager = {
      getSnapshot: () => mockSnapshot,
      getSnapshotAgeMs: () => 100,
      refresh: async () => mockSnapshot,
      patchKeyRevoked: () => {},
      startPeriodicRefresh: () => {},
      stopPeriodicRefresh: () => {},
    } as unknown as SnapshotManager;

    setSnapshotManager(mockManager);
    healthTracker.markSnapshotLoaded();
    healthTracker.markDbSuccess();

    process.env['ENABLE_RATE_LIMITING'] = 'true';
    loadConfig();
    server = await buildServer();
  });

  afterAll(async () => {
    delete process.env['ENABLE_RATE_LIMITING'];
    loadConfig();
    await server.close();
    await fakeUpstream.close();
  });

  beforeEach(() => {
    defaultHealthState.reset();
    fakeUpstream.resetConfig();
  });

  it('falls back from 429 primary to secondary candidate and sets cooldown', async () => {
    // Primary account (OpenAI) returns 429 with Retry-After: 45
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { statusCode: 429, retryAfterSeconds: 45 },
        [GROQ_KEY]: { statusCode: 200 },
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/fallback-combo',
        messages: [{ role: 'user', content: 'Fallback test' }],
      },
    });

    expect(response.statusCode).toBe(200);
    // Verified fallback to Groq on attempt 2
    expect(response.headers['x-gateway-provider']).toBe('groq');
    expect(response.headers['x-gateway-model']).toBe('llama-3.3-70b-versatile');
    expect(response.headers['x-gateway-attempts']).toBe('2');

    // Primary account is now in cooldown: verify in health state
    expect(defaultHealthState.isAvailable('acc_openai')).toBe(false);
    expect(defaultHealthState.isAvailable('acc_groq')).toBe(true);

    // Second request: primary is skipped due to cooldown, directly served by secondary!
    const secondResponse = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/fallback-combo',
        messages: [{ role: 'user', content: 'Second request during cooldown' }],
      },
    });

    expect(secondResponse.statusCode).toBe(200);
    expect(secondResponse.headers['x-gateway-provider']).toBe('groq');
    expect(secondResponse.headers['x-gateway-attempts']).toBe('1');
  });

  it('falls back from 500 server error primary to secondary candidate', async () => {
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { statusCode: 500 },
        [GROQ_KEY]: { statusCode: 200 },
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/fallback-combo',
        messages: [{ role: 'user', content: '500 error fallback test' }],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-gateway-provider']).toBe('groq');
    expect(response.headers['x-gateway-attempts']).toBe('2');
  });

  it('falls back when primary experiences preamble overflow during stream', async () => {
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { preambleOverflow: true },
        [GROQ_KEY]: { statusCode: 200 },
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/fallback-combo',
        messages: [{ role: 'user', content: 'Streaming preamble overflow fallback' }],
        stream: true,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['x-gateway-provider']).toBe('groq');
    expect(response.headers['x-gateway-attempts']).toBe('2');

    const text = response.body;
    expect(text).toContain('Hello stream');
    expect(text).toContain('data: [DONE]');
  });

  it('never falls back after stream commit point (§6.6)', async () => {
    // Primary commits first token, then mid-stream disconnects
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { midStreamDisconnect: true },
        [GROQ_KEY]: { statusCode: 200 },
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/fallback-combo',
        messages: [{ role: 'user', content: 'Mid-stream failure test' }],
        stream: true,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-gateway-provider']).toBe('openai');
    expect(response.headers['x-gateway-attempts']).toBe('1');

    // Body contains initial chunks followed by SSE error and [DONE]
    const text = response.body;
    expect(text).toContain('Hello stream');
    expect(text).toContain('upstream_stream_error');
    expect(text).toContain('data: [DONE]');
  });

  it('honors x-gateway-no-retry: 1 producing exactly one attempt without fallback', async () => {
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { statusCode: 429 },
        [GROQ_KEY]: { statusCode: 200 },
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
        'x-gateway-no-retry': '1',
      },
      payload: {
        model: 'combo/fallback-combo',
        messages: [{ role: 'user', content: 'No-retry test' }],
      },
    });

    // Request halted after attempt 1 despite fallback candidate available
    expect(response.statusCode).toBe(429);
    const body = response.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('all_candidates_rate_limited');
  });

  it('enforces gateway key scope rejecting disallowed models with 403', async () => {
    // scopedKey is only allowed for 'combo/fallback-combo'
    // 1. Calling disallowed direct model -> 403 forbidden_model
    const forbiddenRes = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${scopedKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Scope test' }],
      },
    });

    expect(forbiddenRes.statusCode).toBe(403);
    const forbiddenBody = forbiddenRes.json<{ error: { code: string } }>();
    expect(forbiddenBody.error.code).toBe('forbidden_model');

    // 2. GET /v1/models with scoped key only lists allowed combo
    const modelsRes = await server.inject({
      method: 'GET',
      url: '/v1/models',
      headers: {
        authorization: `Bearer ${scopedKey.rawKey}`,
      },
    });

    expect(modelsRes.statusCode).toBe(200);
    const modelsBody = modelsRes.json<{ data: Array<{ id: string }> }>();
    const ids = modelsBody.data.map((m) => m.id);
    expect(ids).toContain('fallback-combo');
    expect(ids).not.toContain('combo/fallback-combo');
    expect(ids).not.toContain('openai/gpt-4o');
    expect(ids).not.toContain('groq/llama-3.3-70b-versatile');
  });

  it('returns 429 with Retry-After when all candidates are rate limited', async () => {
    // Both candidates return 429
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { statusCode: 429, retryAfterSeconds: 40 },
        [GROQ_KEY]: { statusCode: 429, retryAfterSeconds: 20 },
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/fallback-combo',
        messages: [{ role: 'user', content: 'All rate limited' }],
      },
    });

    expect(response.statusCode).toBe(429);
    const body = response.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('all_candidates_rate_limited');
    expect(response.headers['retry-after']).toBeDefined();
  });

  it('fails over from a 401 primary API-key account to another account of the same provider', async () => {
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { statusCode: 401 },
        [OPENAI_KEY_2]: { statusCode: 200 },
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Auth failover test' }],
      },
    });

    // Primary API-key account 401s; gateway fails over to the second account (§6.7).
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-gateway-provider']).toBe('openai');
    expect(response.headers['x-gateway-attempts']).toBe('2');

    // The failed primary is marked auth_failed and skipped going forward.
    expect(defaultHealthState.isAvailable('acc_openai')).toBe(false);
    expect(defaultHealthState.isAvailable('acc_openai_2')).toBe(true);
  });

  it('skips an auth-failed account on the next request after a 401 failover', async () => {
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { statusCode: 401 },
        [OPENAI_KEY_2]: { statusCode: 200 },
      },
    });

    // First inject: fail over to account #2 (attempts=2)
    const firstResponse = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Post-failover request 1' }],
      },
    });
    expect(firstResponse.statusCode).toBe(200);
    expect(firstResponse.headers['x-gateway-attempts']).toBe('2');

    // The failed primary is written to health state as auth_failed (cooldown = ∞).
    expect(defaultHealthState.get('acc_openai').status).toBe('auth_failed');
    expect(defaultHealthState.isAvailable('acc_openai')).toBe(false);

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Post-failover request' }],
      },
    });

    // Primary is still in cooldown, so it routes straight to account #2.
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-gateway-attempts']).toBe('1');
  });

  it('returns 502 all_candidates_failed when every account of the provider 401s', async () => {
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { statusCode: 401 },
        [OPENAI_KEY_2]: { statusCode: 401 },
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${defaultKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'All accounts auth fail' }],
      },
    });

    // All accounts exhausted with auth failures -> normalized 502 (§6.7.6).
    expect(response.statusCode).toBe(502);
    const body = response.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('all_candidates_failed');
  });
});
