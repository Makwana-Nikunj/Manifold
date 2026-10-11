import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeUpstreamServer } from '@manifold/fake-upstream';
import { Secret } from '@manifold/shared';
import { loadConfig } from '../../src/config/index.js';
import { healthTracker } from '../../src/observability/index.js';
import { PRESETS } from '../../src/providers/presets.js';
import { buildServer } from '../../src/server.js';
import { setSnapshotManager, SnapshotManager } from '../../src/snapshot/index.js';
import type { ConfigSnapshot } from '../../src/snapshot/manager.js';

import { generateGatewayKey } from '../../src/services/key-service.js';

describe('Phase 8: Golden Contract Fixtures Baseline (§8.3, Task 8.3)', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let validKey: ReturnType<typeof generateGatewayKey>;

  beforeAll(async () => {
    fakeUpstream = await createFakeUpstreamServer(4018);
    PRESETS['openai']!.baseUrl = fakeUpstream.url;

    process.env['MAX_UPSTREAM_CONCURRENCY'] = '10';
    loadConfig();

    validKey = generateGatewayKey('dev', 'golden-test');

    const snapshot: ConfigSnapshot = {
      version: 1,
      loadedAt: new Date(),
      stale: false,
      staleSince: null,
      accounts: new Map([
        [
          'acc_golden_openai',
          {
            id: 'acc_golden_openai',
            provider: 'openai',
            label: 'Golden OpenAI Account',
            credentials: Secret.from('mock-upstream-key'),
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
            id: 'model_golden_gpt4o',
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
      combos: new Map(),
      apiKeys: new Map([
        [
          validKey.id,
          {
            id: validKey.id,
            label: validKey.label,
            keyHash: validKey.keyHash,
            scope: null,
            createdAt: new Date(),
            expiresAt: null,
            revokedAt: null,
            lastUsedAt: null,
          },
        ],
      ]),
      settings: { environment: 'dev' },
    };

    // Provide a mocked SnapshotManager
    const mockManager = {
      getSnapshot: () => snapshot,
      getSnapshotAgeMs: () => 10,
      refresh: async () => snapshot,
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
    await fakeUpstream.close();
  });

  it('Golden Fixture 1: Non-streaming chat completion conforms strictly to OpenAI schema', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Say hello' }],
        stream: false,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();

    // Check strict OpenAI top-level fields
    expect(body.id).toMatch(/^chatcmpl-/);
    expect(body.object).toBe('chat.completion');
    expect(typeof body.created).toBe('number');
    expect(body.model).toBe('gpt-4o');
    expect(Array.isArray(body.choices)).toBe(true);
    expect(body.choices.length).toBeGreaterThan(0);

    // Check choice structure
    const choice = body.choices[0];
    expect(choice.index).toBe(0);
    expect(choice.message).toBeDefined();
    expect(choice.message.role).toBe('assistant');
    expect(typeof choice.message.content).toBe('string');
    expect(choice.finish_reason).toBe('stop');

    // Check usage structure
    expect(body.usage).toBeDefined();
    expect(typeof body.usage.prompt_tokens).toBe('number');
    expect(typeof body.usage.completion_tokens).toBe('number');
    expect(typeof body.usage.total_tokens).toBe('number');
  });

  it('Golden Fixture 2: Streaming chat completion emits valid SSE chunks and [DONE] terminator', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Stream message' }],
        stream: true,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');

    const lines = res.body.split('\n');
    const dataLines = lines.filter((l) => l.startsWith('data: '));
    expect(dataLines.length).toBeGreaterThan(0);

    // Verify first data line is a valid chat.completion.chunk
    const firstChunk = JSON.parse(dataLines[0]!.replace(/^data: /, ''));
    expect(firstChunk.object).toBe('chat.completion.chunk');
    expect(firstChunk.choices[0].delta).toBeDefined();

    // Last chunk must be [DONE]
    const lastData = dataLines[dataLines.length - 1];
    expect(lastData).toBe('data: [DONE]');
  });

  it('Golden Fixture 3: Error envelope format adheres strictly to OpenAI error schema', async () => {
    // Test 401 Unauthorized
    const unauthRes = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: 'Bearer gw_dev_invalid_key_1234',
        'content-type': 'application/json',
      },
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'test' }],
      },
    });

    expect(unauthRes.statusCode).toBe(401);
    const unauthBody = unauthRes.json();
    expect(unauthBody.error).toBeDefined();
    expect(unauthBody.error.code).toBe('invalid_api_key');
    expect(typeof unauthBody.error.message).toBe('string');
    expect(unauthBody.request_id).toBeDefined();

    // Test 404 Model Not Found
    const notFoundRes = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${validKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'non-existent-provider/unknown-model',
        messages: [{ role: 'user', content: 'test' }],
      },
    });

    expect(notFoundRes.statusCode).toBe(404);
    const notFoundBody = notFoundRes.json();
    expect(notFoundBody.error.code).toBe('model_not_found');
    expect(notFoundBody.error.type).toBe('invalid_request_error');
    expect(notFoundBody.request_id).toBeDefined();
  });
});
