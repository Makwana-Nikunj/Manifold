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

describe('Phase 4: Deadline Budget Enforcement and Timeout Suite (§6.5, §6.7, Task 4.7)', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let gatewayKey: ReturnType<typeof generateGatewayKey>;

  const OPENAI_KEY = 'mock-openai-account-key';
  const GROQ_KEY = 'mock-groq-account-key';
  const ANTHROPIC_KEY = 'mock-anthropic-account-key';

  beforeAll(async () => {
    fakeUpstream = await createFakeUpstreamServer();

    PRESETS['openai']!.baseUrl = fakeUpstream.url;
    PRESETS['groq']!.baseUrl = fakeUpstream.url;
    PRESETS['openrouter']!.baseUrl = fakeUpstream.url;

    gatewayKey = generateGatewayKey('dev', 'deadline-test-client');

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
          'acc_openrouter',
          {
            id: 'acc_openrouter',
            provider: 'openrouter',
            label: 'OpenRouter Account',
            credentials: Secret.from(ANTHROPIC_KEY),
            encKeyVersion: 'v1',
            priority: 3,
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
        [
          'openrouter/claude-3-5-sonnet',
          {
            id: 'm_claude',
            provider: 'openrouter',
            modelId: 'claude-3-5-sonnet',
            displayName: 'Claude 3.5 Sonnet',
            contextLimit: 200000,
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
          'tight-deadline-combo',
          {
            id: 'cb_tight',
            name: 'tight-deadline-combo',
            description: 'Combo with 2.2s total deadline',
            enabled: true,
            strategy: 'fallback',
            strategyConfig: null,
            budget: null,
            schemaVersion: 1,
            policy: {
              maxAttempts: 3,
              deadlineMs: 2500, // 2.5s total deadline
              ttftTimeoutMs: 1500,
              allowFallback: true,
              requiredCapabilities: ['chat'],
              allowUnknownCapabilities: false,
            },
            createdAt: new Date(),
            updatedAt: new Date(),
            candidates: [
              {
                id: 'cand_1',
                comboId: 'cb_tight',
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
                comboId: 'cb_tight',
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
        [
          'timeout-fallback-combo',
          {
            id: 'cb_timeout',
            name: 'timeout-fallback-combo',
            description: 'Combo with short TTFT timeout that falls back',
            enabled: true,
            strategy: 'fallback',
            strategyConfig: null,
            budget: null,
            schemaVersion: 1,
            policy: {
              maxAttempts: 2,
              deadlineMs: 10000,
              ttftTimeoutMs: 300, // 300ms attempt timeout
              allowFallback: true,
              requiredCapabilities: ['chat'],
              allowUnknownCapabilities: false,
            },
            createdAt: new Date(),
            updatedAt: new Date(),
            candidates: [
              {
                id: 'cand_t1',
                comboId: 'cb_timeout',
                group: 'main',
                position: 0,
                provider: 'openai',
                modelId: 'gpt-4o',
                weight: null,
                accountAllowlist: ['acc_openai'],
                settings: null,
              },
              {
                id: 'cand_t2',
                comboId: 'cb_timeout',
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
          gatewayKey.id,
          {
            id: gatewayKey.id,
            label: gatewayKey.label,
            keyHash: gatewayKey.keyHash,
            scope: null,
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

  it('aborts candidate when ttftTimeoutMs expires and falls back to secondary candidate', async () => {
    // Primary account (OpenAI) takes 600ms, exceeding ttftTimeoutMs (300ms)
    // Secondary account (Groq) responds immediately with 200
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { delayMs: 600, statusCode: 200 },
        [GROQ_KEY]: { statusCode: 200 },
      },
    });

    const startTime = Date.now();
    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${gatewayKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/timeout-fallback-combo',
        messages: [{ role: 'user', content: 'TTFT timeout test' }],
        stream: true,
      },
    });
    const elapsed = Date.now() - startTime;

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-gateway-provider']).toBe('groq');
    expect(response.headers['x-gateway-attempts']).toBe('2');
    // First attempt timed out at ~300ms, then second attempt succeeded
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(1000);
  });

  it('rejects next attempt with 504 deadline_exceeded when remaining budget is < 2000ms', async () => {
    // Primary account takes 700ms and fails with 500
    // Combo has deadlineMs: 2500ms
    // After attempt 1: 2500 - 700 = ~1800ms remaining, which is < MIN_ATTEMPT_BUDGET_MS (2000ms)
    // Gateway must abort and return 504 deadline_exceeded without attempting candidate 2
    fakeUpstream.setConfig({
      accountOverrides: {
        [OPENAI_KEY]: { delayMs: 700, statusCode: 500 },
        [GROQ_KEY]: { statusCode: 200 },
      },
    });

    const startTime = Date.now();
    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${gatewayKey.rawKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/tight-deadline-combo',
        messages: [{ role: 'user', content: 'Tight deadline test' }],
      },
    });
    const elapsed = Date.now() - startTime;

    expect(response.statusCode).toBe(504);
    const body = response.json<{ error: { code: string; message: string } }>();
    expect(body.error.code).toBe('deadline_exceeded');
    // Candidate 2 was never executed
    expect(elapsed).toBeLessThan(2000);
  });
});
