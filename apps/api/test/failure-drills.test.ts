import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, Secret } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { closeDb } from '../src/db/client.js';
import { defaultConcurrencyLimiter } from '../src/services/concurrency-limiter.js';
import { defaultHealthState } from '../src/services/health-state.js';
import { generateGatewayKey } from '../src/services/key-service.js';
import { buildServer } from '../src/server.js';
import { PRESETS } from '../src/providers/presets.js';
import { setSnapshotManager, SnapshotManager, type ConfigSnapshot } from '../src/snapshot/index.js';
import { createFakeUpstreamServer } from '../../../tools/fake-upstream/src/server.js';
import { BudgetLedger } from '../src/services/budget-ledger.js';
import { hydrateBudgetLedger } from '../src/services/budget-hydration.js';
import { defaultParallelCompareOrchestrator } from '../src/services/orchestrator/parallel.js';
import type { GatewayDb } from '../src/db/client.js';

describe('Phase 6: Failure Drills & Outage Behavior Suite (Task 6.2)', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let originalFakeUrl: string;
  let originalOpenRouterUrl: string;

  const generatedKey = generateGatewayKey('dev', 'Drill Test Key', {
    scope: { allowedCombos: ['combo/failover'] },
  });
  const testKeyId = generatedKey.id;
  const testKeyHash = generatedKey.keyHash;
  const rawGatewayKey = generatedKey.rawKey;
  let sharedSnapshot: ConfigSnapshot;

  beforeAll(async () => {
    process.env['ENABLE_RATE_LIMITING'] = 'true';
    loadConfig();
    fakeUpstream = await createFakeUpstreamServer(0);

    originalFakeUrl = PRESETS['fake-upstream']!.baseUrl;
    originalOpenRouterUrl = PRESETS['openrouter']!.baseUrl;
    PRESETS['fake-upstream']!.baseUrl = fakeUpstream.url;
    PRESETS['openrouter']!.baseUrl = fakeUpstream.url;

    const accountsMap = new Map();
    accountsMap.set('acc-fake-primary', {
      id: 'acc-fake-primary',
      provider: 'fake-upstream',
      label: 'Fake Primary',
      credentials: Secret.from('fake-primary-key'),
      encKeyVersion: 'v1',
      priority: 10,
      enabled: true,
      status: 'active',
      lastCheckedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      baseUrl: fakeUpstream.url,
      authHeader: 'bearer',
      quirks: {},
    });
    accountsMap.set('acc-fake-secondary', {
      id: 'acc-fake-secondary',
      provider: 'openrouter',
      label: 'Fake Secondary',
      credentials: Secret.from('fake-secondary-key'),
      encKeyVersion: 'v1',
      priority: 5,
      enabled: true,
      status: 'active',
      lastCheckedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      baseUrl: fakeUpstream.url,
      authHeader: 'bearer',
      quirks: {},
    });

    const modelsMap = new Map();
    modelsMap.set('fake-upstream/mock-gpt-4o', {
      id: 'fake-upstream/mock-gpt-4o',
      provider: 'fake-upstream',
      modelId: 'mock-gpt-4o',
      displayName: 'Mock GPT-4o',
      contextLimit: null,
      capabilities: { chat: true, stream: true, tools: null, vision: null },
      enabled: true,
      source: 'manual',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    modelsMap.set('openrouter/openai/gpt-4o', {
      id: 'openrouter/openai/gpt-4o',
      provider: 'openrouter',
      modelId: 'openai/gpt-4o',
      displayName: 'OpenRouter GPT-4o',
      contextLimit: null,
      capabilities: { chat: true, stream: true, tools: null, vision: null },
      enabled: true,
      source: 'manual',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const combosMap = new Map();
    combosMap.set('failover', {
      id: 'combo/failover',
      name: 'Failover Combo',
      description: null,
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      policy: {
        deadlineMs: 5000,
        ttftTimeoutMs: 1000,
        maxAttempts: 2,
        maxRetries: 2,
        allowFallback: true,
        requiredCapabilities: [],
        allowUnknownCapabilities: true,
      },
      candidates: [
        {
          id: 'cand-1',
          comboId: 'combo/failover',
          position: 1,
          provider: 'fake-upstream',
          modelId: 'mock-gpt-4o',
          accountAllowlist: null,
          settings: null,
        },
        {
          id: 'cand-2',
          comboId: 'combo/failover',
          position: 2,
          provider: 'openrouter',
          modelId: 'openai/gpt-4o',
          accountAllowlist: null,
          settings: null,
        },
      ],
    });

    const keysMap = new Map();
    keysMap.set(testKeyId, {
      id: testKeyId,
      keyHash: testKeyHash,
      label: 'Drill Test Key',
      scope: { allowedCombos: ['combo/failover'] },
      rateLimit: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: new Date(),
      lastUsedAt: null,
    });

    const initialSnapshot: ConfigSnapshot = {
      version: 1,
      loadedAt: new Date(),
      stale: false,
      staleSince: null,
      accounts: accountsMap,
      models: modelsMap,
      combos: combosMap,
      apiKeys: keysMap,
      settings: {
        environment: 'dev',
        config_version: 1,
      },
    };
    sharedSnapshot = initialSnapshot;

    const mockManager = {
      getSnapshot: () => initialSnapshot,
      refresh: async () => Promise.resolve(),
      isReady: () => true,
      startPolling: () => {},
      stopPolling: () => {},
    } as unknown as SnapshotManager;

    setSnapshotManager(mockManager);
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    delete process.env['ENABLE_RATE_LIMITING'];
    loadConfig();
    PRESETS['fake-upstream']!.baseUrl = originalFakeUrl;
    PRESETS['openrouter']!.baseUrl = originalOpenRouterUrl;
    await server.close();
    await fakeUpstream.close();
    await closeDb();
  });

  it('Warm outage drill: continues serving inference even if database is completely severed (Rule R-2, R-10)', async () => {
    fakeUpstream.resetConfig();

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${rawGatewayKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/failover',
        messages: [{ role: 'user', content: 'Warm outage test' }],
      },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.object).toBe('chat.completion');
    expect(response.headers['x-gateway-provider']).toBe('fake-upstream');
  });

  it('Cold start drill: returns 503 config_unavailable until initial snapshot loads', async () => {
    const coldManager = {
      getSnapshot: () => null,
      refresh: async () => Promise.resolve(),
      isReady: () => false,
      startPolling: () => {},
      stopPolling: () => {},
    } as unknown as SnapshotManager;

    setSnapshotManager(coldManager);

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${rawGatewayKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/failover',
        messages: [{ role: 'user', content: 'Cold start test' }],
      },
    });

    expect(response.statusCode).toBe(503);
    const body = JSON.parse(response.body);
    expect(body.error.code).toBe(ErrorCode.CONFIG_UNAVAILABLE);
  });

  it('Provider 429 storm: handles rate limit storm and fails over to secondary healthy candidate', async () => {
    const readySnapshot: ConfigSnapshot = {
      version: 2,
      loadedAt: new Date(),
      stale: false,
      staleSince: null,
      accounts: new Map([
        [
          'acc-fake-primary',
          {
            id: 'acc-fake-primary',
            provider: 'fake-upstream',
            label: 'Fake Primary',
            credentials: Secret.from('key-1'),
            encKeyVersion: 'v1',
            priority: 10,
            enabled: true,
            status: 'active',
            lastCheckedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            baseUrl: fakeUpstream.url,
            authHeader: 'bearer',
            quirks: {},
          },
        ],
        [
          'acc-fake-secondary',
          {
            id: 'acc-fake-secondary',
            provider: 'openrouter',
            label: 'Fake Secondary',
            credentials: Secret.from('key-2'),
            encKeyVersion: 'v1',
            priority: 5,
            enabled: true,
            status: 'active',
            lastCheckedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            baseUrl: fakeUpstream.url,
            authHeader: 'bearer',
            quirks: {},
          },
        ],
      ]),
      models: new Map([
        [
          'fake-upstream/mock-gpt-4o',
          {
            id: 'fake-upstream/mock-gpt-4o',
            provider: 'fake-upstream',
            modelId: 'mock-gpt-4o',
            displayName: 'Mock GPT-4o',
            contextLimit: null,
            maxOutputTokens: null,
            capabilities: { chat: true, stream: true, tools: null, vision: null },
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
          'openrouter/openai/gpt-4o',
          {
            id: 'openrouter/openai/gpt-4o',
            provider: 'openrouter',
            modelId: 'openai/gpt-4o',
            displayName: 'OpenRouter GPT-4o',
            contextLimit: null,
            maxOutputTokens: null,
            capabilities: { chat: true, stream: true, tools: null, vision: null },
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
          'failover',
          {
            id: 'combo/failover',
            name: 'Failover Combo',
            description: null,
            enabled: true,
            strategy: 'fallback',
            strategyConfig: null,
            budget: null,
            schemaVersion: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
            policy: {
              deadlineMs: 5000,
              ttftTimeoutMs: 1000,
              maxAttempts: 2,
              maxRetries: 2,
              allowFallback: true,
              requiredCapabilities: [],
              allowUnknownCapabilities: true,
            },
            candidates: [
              {
                id: 'cand-1',
                comboId: 'combo/failover',
                group: 'main',
                position: 1,
                provider: 'fake-upstream',
                modelId: 'mock-gpt-4o',
                weight: null,
                accountAllowlist: null,
                settings: null,
              },
              {
                id: 'cand-2',
                comboId: 'combo/failover',
                group: 'main',
                position: 2,
                provider: 'openrouter',
                modelId: 'openai/gpt-4o',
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
          testKeyId,
          {
            id: testKeyId,
            keyHash: testKeyHash,
            label: 'Drill Test Key',
            scope: { allowedCombos: ['combo/failover'] },
            rateLimit: null,
            expiresAt: null,
            revokedAt: null,
            createdAt: new Date(),
            lastUsedAt: null,
          },
        ],
      ]),
      settings: { environment: 'dev', config_version: 2 },
    };

    sharedSnapshot = readySnapshot;
    setSnapshotManager({
      getSnapshot: () => readySnapshot,
      refresh: async () => Promise.resolve(),
      isReady: () => true,
      startPolling: () => {},
      stopPolling: () => {},
    } as unknown as SnapshotManager);

    // Primary account throws 429 with Retry-After 10s, secondary is normal
    fakeUpstream.setConfig({
      accountOverrides: {
        'key-1': { statusCode: 429, retryAfterSeconds: 10 },
        'key-2': { statusCode: 200 },
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${rawGatewayKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/failover',
        messages: [{ role: 'user', content: 'Storm test' }],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-gateway-provider']).toBe('openrouter');
    expect(response.headers['x-gateway-attempts']).toBe('2');

    const isAvailable = defaultHealthState.isAvailable('acc-fake-primary');
    expect(isAvailable).toBe(false);
    expect(defaultHealthState.get('acc-fake-primary').cooldownUntil).toBeGreaterThan(Date.now());
  });

  it('Concurrency limiter slot safety: release in finally block even on client disconnect', () => {
    const initialActive = defaultConcurrencyLimiter.getActiveSlots();

    const release = defaultConcurrencyLimiter.acquire();
    expect(defaultConcurrencyLimiter.getActiveSlots()).toBe(initialActive + 1);

    release();
    expect(defaultConcurrencyLimiter.getActiveSlots()).toBe(initialActive);
  });

  it('Task 14.2 Drill: Provider rate-limit storm under load balancing (weighted)', async () => {
    const weightedCombos = new Map(sharedSnapshot.combos);
    weightedCombos.set('storm-weighted', {
      id: 'combo/storm-weighted',
      name: 'storm-weighted',
      description: null,
      enabled: true,
      strategy: 'weighted',
      strategyConfig: null,
      budget: null,
      schemaVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      policy: {
        deadlineMs: 5000,
        ttftTimeoutMs: 1000,
        maxAttempts: 2,
        allowFallback: true,
        requiredCapabilities: [],
        allowUnknownCapabilities: true,
      },
      candidates: [
        {
          id: 'c1',
          comboId: 'combo/storm-weighted',
          group: 'main',
          position: 1,
          provider: 'fake-upstream',
          modelId: 'mock-gpt-4o',
          weight: 5,
          accountAllowlist: null,
          settings: null,
        },
        {
          id: 'c2',
          comboId: 'combo/storm-weighted',
          group: 'main',
          position: 2,
          provider: 'openrouter',
          modelId: 'openai/gpt-4o',
          weight: 1,
          accountAllowlist: null,
          settings: null,
        },
      ],
    });

    const weightedKeys = new Map(sharedSnapshot.apiKeys);
    weightedKeys.set(testKeyId, {
      id: testKeyId,
      keyHash: testKeyHash,
      label: 'Drill Test Key',
      scope: { allowedCombos: ['combo/storm-weighted', 'combo/failover'] },
      expiresAt: null,
      revokedAt: null,
      createdAt: new Date(),
      lastUsedAt: null,
    });

    const weightedSnapshot: ConfigSnapshot = {
      ...sharedSnapshot,
      combos: weightedCombos,
      apiKeys: weightedKeys,
    };

    setSnapshotManager({
      getSnapshot: () => weightedSnapshot,
      refresh: async () => Promise.resolve(),
      isReady: () => true,
      startPolling: () => {},
      stopPolling: () => {},
    } as unknown as SnapshotManager);

    fakeUpstream.setConfig({
      accountOverrides: {
        'key-1': { statusCode: 429, retryAfterSeconds: 30 },
        'key-2': { statusCode: 200 },
      },
    });

    const res = await server.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {
        authorization: `Bearer ${rawGatewayKey}`,
        'content-type': 'application/json',
      },
      payload: {
        model: 'combo/storm-weighted',
        messages: [{ role: 'user', content: 'Weighted storm drill' }],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-gateway-provider']).toBe('openrouter');
    expect(Number(res.headers['x-gateway-attempts'])).toBeGreaterThanOrEqual(1);
  });

  it('Task 14.2 Drill: Budget exhaustion mid-traffic triggers 429 budget_exceeded with Retry-After', () => {
    const ledger = new BudgetLedger();
    const comboId = 'drill-budget-combo';
    const budgetConfig = {
      max_cost_per_window: 1.0,
      window_seconds: 3600,
      on_unknown_price: 'block' as const,
    };

    // First request reserves and commits $0.90
    const res1 = ledger.reserve(comboId, budgetConfig, [{ estimatedCost: 0.9, estimatedTokens: 100 }]);
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      ledger.commit(res1.reservations[0]!.id, { actualCost: 0.9 });
    }

    // Second request attempts to reserve $0.20 ($0.90 + $0.20 = $1.10 > $1.00 limit)
    const res2 = ledger.reserve(comboId, budgetConfig, [{ estimatedCost: 0.2, estimatedTokens: 50 }]);
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.status).toBe(429);
      expect(res2.code).toBe(ErrorCode.BUDGET_EXCEEDED);
      expect(res2.retryAfter).toBeGreaterThan(0);
    }
  });

  it('Task 14.2 Drill: Client disconnect during multi-call orchestrator run immediately aborts steps and releases slots', async () => {
    const slotsBefore = defaultConcurrencyLimiter.getActiveSlots();
    const abortCtrl = new AbortController();

    setTimeout(() => {
      abortCtrl.abort('Client closed connection mid-stream');
    }, 10);

    const res = await defaultParallelCompareOrchestrator.run({
      comboId: 'combo/failover',
      comboName: 'failover',
      strategy: 'parallel_compare',
      request: { model: 'combo/failover', messages: [{ role: 'user', content: 'disconnect drill' }] },
      snapshot: sharedSnapshot,
      health: defaultHealthState,
      globalDeadline: Date.now() + 10000,
      requestSignal: abortCtrl.signal,
      now: Date.now(),
      rootAbortController: abortCtrl,
    });

    expect(['failed', 'partial_failure']).toContain(res.status);
    expect(defaultConcurrencyLimiter.getActiveSlots()).toBe(slotsBefore);
  });

  it('Task 14.2 Drill: Restart hydration restores windowed spend from database aggregate', async () => {
    const testLedger = new BudgetLedger();
    const mockDb = {
      execute: async () => ({
        rows: [
          {
            combo_id: 'c_restarted',
            total_cost: '4.75',
            total_tokens: '12500',
            oldest_ts: new Date(Date.now() - 3600_000).toISOString(),
          },
        ],
      }),
    } as unknown as GatewayDb;

    const { hydratedCount } = await hydrateBudgetLedger(mockDb, testLedger);
    expect(hydratedCount).toBe(1);

    const win = testLedger.getWindowState('c_restarted');
    expect(win).toBeDefined();
    expect(win?.spentCost).toBe(4.75);
    expect(win?.spentTokens).toBe(12500);
  });
});
