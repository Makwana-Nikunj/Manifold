import { createFakeUpstreamServer } from '@manifold/fake-upstream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secret } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { healthTracker } from '../src/observability/index.js';
import { PRESETS } from '../src/providers/presets.js';
import { buildServer } from '../src/server.js';
import { generateGatewayKey } from '../src/services/key-service.js';
import { setSnapshotManager, SnapshotManager } from '../src/snapshot/index.js';
import type { ConfigSnapshot } from '../src/snapshot/manager.js';

describe('Anthropic Messages API Compatibility (/v1/messages)', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let validKey: ReturnType<typeof generateGatewayKey>;

  beforeAll(async () => {
    fakeUpstream = await createFakeUpstreamServer();

    // Route fake-upstream & anthropic presets to fake upstream
    PRESETS['openai']!.baseUrl = fakeUpstream.url;
    PRESETS['anthropic']!.baseUrl = fakeUpstream.url;

    validKey = generateGatewayKey('dev', 'claude-code-test-client');

    const mockSnapshot: ConfigSnapshot = {
      version: 1,
      loadedAt: new Date(),
      stale: false,
      staleSince: null,
      accounts: new Map([
        [
          'acc_fake_anthropic',
          {
            id: 'acc_fake_anthropic',
            provider: 'anthropic',
            label: 'Fake Anthropic Account',
            credentials: Secret.from('mock-anthropic-key'),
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
          'anthropic/claude-3-7-sonnet',
          {
            id: 'model_claude_37',
            provider: 'anthropic',
            modelId: 'claude-3-7-sonnet',
            displayName: 'Claude 3.7 Sonnet',
            capabilities: {
              chat: true,
              stream: true,
              tools: true,
              vision: true,
              jsonMode: true,
            },
            contextWindow: 200000,
            maxOutputTokens: 8192,
            pricing: { promptCostPer1k: 0.003, completionCostPer1k: 0.015 },
            enabled: true,
            visible: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      ]),
      combos: new Map([
        [
          'claude-balanced',
          {
            id: 'combo_claude_balanced',
            name: 'claude-balanced',
            displayName: 'Claude Balanced',
            description: null,
            strategy: 'fallback',
            enabled: true,
            policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 5000, allowFallback: true },
            budget: null,
            candidates: [
              {
                id: 'cand_1',
                comboId: 'combo_claude_balanced',
                provider: 'anthropic',
                modelId: 'claude-3-7-sonnet',
                group: 'main',
                position: 1,
                weight: null,
                accountAllowlist: null,
              },
            ],
            createdAt: new Date(),
            updatedAt: new Date(),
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
            expiresAt: null,
            revokedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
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
    healthTracker.markSnapshotLoaded(1);
    healthTracker.markDbSuccess();

    server = await buildServer({ config: loadConfig() });
  });

  afterAll(async () => {
    await server.close();
    await fakeUpstream.close();
  });

  it('rejects requests with missing API key in Anthropic error format', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/v1/messages',
      payload: {
        model: 'claude-3-7-sonnet',
        messages: [{ role: 'user', content: 'Hello' }],
        max_tokens: 1024,
      },
    });

    expect(res.statusCode).toBe(401);
    expect(res.headers['anthropic-version']).toBe('2023-06-01');
    const body = res.json();
    expect(body.type).toBe('error');
    expect(body.error.type).toBe('authentication_error');
  });

  it('authenticates via x-api-key header and serves non-streaming Anthropic message', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: {
        'x-api-key': validKey.rawKey,
        'anthropic-version': '2023-06-01',
      },
      payload: {
        model: 'claude-3-7-sonnet',
        system: 'You are an expert pair programmer.',
        messages: [{ role: 'user', content: 'What is 2+2?' }],
        max_tokens: 256,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['anthropic-version']).toBe('2023-06-01');
    const body = res.json();
    expect(body.type).toBe('message');
    expect(body.role).toBe('assistant');
    expect(body.model).toBe('claude-3-7-sonnet');
    expect(Array.isArray(body.content)).toBe(true);
    expect(body.content[0].type).toBe('text');
    expect(body.stop_reason).toBe('end_turn');
    expect(body.usage).toBeDefined();
    expect(body.usage.input_tokens).toBeGreaterThanOrEqual(0);
  });

  it('serves requests directed to /v1/v1/messages and /messages aliases', async () => {
    for (const url of ['/v1/v1/messages', '/messages']) {
      const res = await server.inject({
        method: 'POST',
        url,
        headers: {
          'x-api-key': validKey.rawKey,
          'anthropic-version': '2023-06-01',
        },
        payload: {
          model: 'claude-3-7-sonnet',
          messages: [{ role: 'user', content: 'Ping' }],
          max_tokens: 64,
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers['anthropic-version']).toBe('2023-06-01');
      const body = res.json();
      expect(body.type).toBe('message');
    }
  });

  it('accepts role: "system" within messages array as sent by Claude Code', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: {
        'x-api-key': validKey.rawKey,
        'anthropic-version': '2023-06-01',
      },
      payload: {
        model: 'claude-3-7-sonnet',
        messages: [
          { role: 'user', content: 'Hello' },
          { role: 'system', content: 'You are an internal helper.' },
          { role: 'user', content: 'What is 2+2?' },
        ],
        max_tokens: 64,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['anthropic-version']).toBe('2023-06-01');
    const body = res.json();
    expect(body.type).toBe('message');
  });

  it('resolves date-versioned models (e.g. claude-3-7-sonnet-20250219) cleanly', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: {
        'x-api-key': validKey.rawKey,
        'anthropic-version': '2023-06-01',
      },
      payload: {
        model: 'claude-3-7-sonnet-20250219',
        messages: [{ role: 'user', content: 'Hello!' }],
        max_tokens: 100,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.type).toBe('message');
    expect(body.model).toBe('claude-3-7-sonnet-20250219');
  });

  it('streams responses in Anthropic SSE event format (message_start -> content_block_delta -> message_stop)', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: {
        'x-api-key': validKey.rawKey,
        'anthropic-version': '2023-06-01',
      },
      payload: {
        model: 'claude-3-7-sonnet',
        messages: [{ role: 'user', content: 'Tell me a one line joke' }],
        max_tokens: 100,
        stream: true,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.headers['anthropic-version']).toBe('2023-06-01');

    const rawSse = res.payload;
    expect(rawSse).toContain('event: message_start');
    expect(rawSse).toContain('event: content_block_start');
    expect(rawSse).toContain('event: content_block_delta');
    expect(rawSse).toContain('event: content_block_stop');
    expect(rawSse).toContain('event: message_delta');
    expect(rawSse).toContain('event: message_stop');

    // Verify message_start JSON payload
    const lines = rawSse.split('\n');
    const startDataLine = lines.find((l) => l.startsWith('data: {"type":"message_start"'));
    expect(startDataLine).toBeDefined();
    const startPayload = JSON.parse(startDataLine!.slice(6));
    expect(startPayload.message.role).toBe('assistant');
    expect(startPayload.message.model).toBe('claude-3-7-sonnet');
  });

  it('supports tools and tool calling in Anthropic format', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: {
        'x-api-key': validKey.rawKey,
        'anthropic-version': '2023-06-01',
      },
      payload: {
        model: 'claude-3-7-sonnet',
        messages: [{ role: 'user', content: 'Get weather for Paris' }],
        max_tokens: 256,
        tools: [
          {
            name: 'get_weather',
            description: 'Get weather for a location',
            input_schema: {
              type: 'object',
              properties: {
                location: { type: 'string' },
              },
              required: ['location'],
            },
          },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.type).toBe('message');
    expect(Array.isArray(body.content)).toBe(true);
  });
});
