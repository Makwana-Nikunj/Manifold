import { createFakeUpstreamServer } from '@manifold/fake-upstream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import OpenAI from 'openai';
import { Secret } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { healthTracker } from '../src/observability/index.js';
import { PRESETS } from '../src/providers/presets.js';
import { buildServer } from '../src/server.js';
import { generateGatewayKey } from '../src/services/key-service.js';
import { defaultHealthState } from '../src/services/router.js';
import { setSnapshotManager, SnapshotManager } from '../src/snapshot/index.js';
import type { ConfigSnapshot } from '../src/snapshot/manager.js';

describe('Phase 3: Authenticated Completions & Upstream Integration', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let validKey: ReturnType<typeof generateGatewayKey>;

  beforeAll(async () => {
    // 1. Start fake upstream server
    fakeUpstream = await createFakeUpstreamServer();

    // 2. Point 'openai' and 'fake-upstream' preset baseUrl to fake upstream
    PRESETS['openai']!.baseUrl = fakeUpstream.url;
    PRESETS['fake-upstream']!.baseUrl = fakeUpstream.url;

    // 3. Setup mock snapshot with fake upstream accounts and models
    validKey = generateGatewayKey('dev', 'test-completion-client');

    const mockSnapshot: ConfigSnapshot = {
      version: 1,
      loadedAt: new Date(),
      stale: false,
      staleSince: null,
      accounts: new Map([
        [
          'acc_fake_openai',
          {
            id: 'acc_fake_openai',
            provider: 'openai',
            label: 'Fake OpenAI Account',
            credentials: Secret.from('mock-upstream-api-key'),
            encKeyVersion: 'v1',
            priority: 1,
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
            id: 'model_gpt4o',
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
      ]),
      combos: new Map([
        [
          'test-combo',
          {
            id: 'combo_1',
            name: 'test-combo',
            description: 'Test combo',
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
                id: 'c1',
                comboId: 'combo_1',
                group: 'main',
                position: 0,
                provider: 'openai',
                modelId: 'gpt-4o',
                weight: null,
                accountAllowlist: null,
                settings: null,
              },
            ],
          },
        ],
      ]),
      apiKeys: new Map([
        [
          validKey.id,
          {
            id: validKey.id,
            label: validKey.label,
            keyHash: validKey.keyHash,
            scope: null,
            createdAt: new Date(),
            lastUsedAt: null,
            expiresAt: null,
            revokedAt: null,
          },
        ],
      ]),
      settings: { environment: 'dev' },
    };

    // Mock snapshot manager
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

    // 4. Build fastify server
    loadConfig();
    server = await buildServer();
  });

  afterAll(async () => {
    await server.close();
    await fakeUpstream.close();
  });

  beforeEach(() => {
    defaultHealthState.reset();
    fakeUpstream.resetConfig();
  });

  it('GET /v1/models requires gateway authentication', async () => {
    // Unauthenticated -> 401
    const unauthRes = await server.inject({
      method: 'GET',
      url: '/v1/models',
    });
    expect(unauthRes.statusCode).toBe(401);

    // Authenticated -> 200 list
    const authRes = await server.inject({
      method: 'GET',
      url: '/v1/models',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
      },
    });

    expect(authRes.statusCode).toBe(200);
    const body = authRes.json<{ object: string; data: Array<{ id: string }> }>();
    expect(body.object).toBe('list');
    const ids = body.data.map((d) => d.id);
    expect(ids).toContain('test-combo');
    expect(ids).not.toContain('combo/test-combo');
    expect(ids).not.toContain('openai/gpt-4o');
  });

  it('GET /v1/models/:modelId retrieves specific model', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/v1/models/openai/gpt-4o',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<{ id: string; owned_by: string }>();
    expect(body.id).toBe('openai/gpt-4o');
    expect(body.owned_by).toBe('openai');
  });

  it('POST /v1/chat/completions (non-streaming) returns OpenAI completion', async () => {
    fakeUpstream.resetConfig();

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Say hello!' }],
        temperature: 0.7,
        user: 'client-alice', // ignored field
      },
    });

    expect(response.statusCode).toBe(200);

    // Verify response headers
    expect(response.headers['x-request-id']).toBeDefined();
    expect(response.headers['x-gateway-provider']).toBe('openai');
    expect(response.headers['x-gateway-model']).toBe('gpt-4o');
    expect(response.headers['x-gateway-attempts']).toBe('1');
    expect(response.headers['x-gateway-ignored-fields']).toBe('user');

    // Verify body
    const body = response.json<{
      choices: Array<{ message: { content: string } }>;
      usage: { total_tokens: number };
    }>();
    expect(body.choices[0]?.message.content).toBe('Hello from the fake upstream provider!');
    expect(body.usage.total_tokens).toBe(18);
  });

  it('POST /v1/chat/completions (streaming) delivers SSE stream', async () => {
    fakeUpstream.resetConfig();

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Stream test' }],
        stream: true,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['x-gateway-provider']).toBe('openai');

    const text = response.body;
    expect(text).toContain('data: ');
    expect(text).toContain('Hello stream');
    expect(text).toContain('data: [DONE]');
  });

  it('handles preamble overflow failing attempt before commit', async () => {
    fakeUpstream.setConfig({ preambleOverflow: true });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Overflow test' }],
        stream: true,
      },
    });

    // Preamble overflow failed before commit, and since only 1 candidate was configured, all failed -> 502
    expect(response.statusCode).toBe(502);
    const body = response.json<{ error: { code: string; message: string } }>();
    expect(body.error.code).toBe('all_candidates_failed');
    expect(body.error.message).toContain('Preamble overflow');
  });

  it('handles upstream rate limits (429) returning all_candidates_rate_limited without setting cooldown when rate limiting is disabled', async () => {
    fakeUpstream.setConfig({ statusCode: 429, retryAfterSeconds: 45 });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Rate limit test' }],
      },
    });

    expect(response.statusCode).toBe(429);
    const body = response.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('all_candidates_rate_limited');
    expect(defaultHealthState.isAvailable('acc_fake_openai')).toBe(true);

    // Subsequent request succeeds immediately once upstream recovers (no local cooldown lockout)
    fakeUpstream.resetConfig();
    const recoveryRes = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Recovery test' }],
      },
    });
    expect(recoveryRes.statusCode).toBe(200);
  });

  it('resolves combo fallback chain and canonical names', async () => {
    fakeUpstream.resetConfig();

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/test-combo',
        messages: [{ role: 'user', content: 'Combo test' }],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-gateway-provider']).toBe('openai');
    expect(response.headers['x-gateway-model']).toBe('gpt-4o');
  });

  it('official OpenAI Node SDK completes non-streaming and streaming prompts against gateway', async () => {
    fakeUpstream.resetConfig();

    const address = await server.listen({ port: 0, host: '127.0.0.1' });

    const client = new OpenAI({
      baseURL: `${address}/v1`,
      apiKey: validKey.rawKey,
    });

    // 1. Non-streaming completion
    const completion = await client.chat.completions.create({
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'SDK smoke test' }],
    });

    expect(completion.id).toBeDefined();
    expect(completion.choices[0]?.message.content).toBe('Hello from the fake upstream provider!');
    expect(completion.model).toBe('gpt-4o');

    // 2. Streaming completion
    const stream = await client.chat.completions.create({
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'SDK streaming test' }],
      stream: true,
    });

    let streamContent = '';
    for await (const chunk of stream) {
      streamContent += chunk.choices[0]?.delta.content ?? '';
    }
    expect(streamContent).toBe('Hello stream');
  });
});
