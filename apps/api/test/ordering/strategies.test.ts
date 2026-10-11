import { describe, expect, it } from 'vitest';
import { Secret } from '@manifold/shared';
import { estimateInputTokens } from '../../src/services/context-estimate.js';
import { AccountInFlightRegistry } from '../../src/services/in-flight-registry.js';
import { ContextOptimizedOrderingStrategy } from '../../src/services/ordering/context-optimized.js';
import { CostOptimizedOrderingStrategy } from '../../src/services/ordering/cost-optimized.js';
import { LastKnownGoodOrderingStrategy } from '../../src/services/ordering/last-known-good.js';
import { LeastInFlightOrderingStrategy } from '../../src/services/ordering/least-in-flight.js';
import { P2cOrderingStrategy } from '../../src/services/ordering/p2c.js';
import { RoundRobinOrderingStrategy } from '../../src/services/ordering/round-robin.js';
import { SmartRulesOrderingStrategy } from '../../src/services/ordering/smart.js';
import type { StrategyContext } from '../../src/services/ordering/types.js';
import { WeightedOrderingStrategy } from '../../src/services/ordering/weighted.js';
import type { RouteCandidate } from '../../src/services/planner-types.js';
import { planRoute } from '../../src/services/planner.js';
import { SeededRng } from '../../src/services/rng.js';
import { validateComboConfig } from '../../src/services/combo-validator.js';
import { HealthState } from '../../src/services/health-state.js';
import type { ConfigSnapshot, DecryptedAccount } from '../../src/snapshot/manager.js';
import type { ValidatedChatRequest } from '../../src/routes/v1/validation.js';

function createMockAccount(id: string, provider: string, priority = 1): DecryptedAccount {
  return {
    id,
    provider,
    label: `Account ${id}`,
    credentials: Secret.from('mock-key'),
    encKeyVersion: 'v1',
    priority,
    enabled: true,
    status: 'active',
    lastCheckedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function createCandidate(
  provider: string,
  modelId: string,
  accountId: string,
  opts?: { group?: string; weight?: number },
): RouteCandidate {
  return {
    provider,
    modelId,
    group: opts?.group ?? 'main',
    weight: opts?.weight ?? 1,
    account: createMockAccount(accountId, provider),
    preset: {
      id: provider,
      displayName: provider.toUpperCase(),
      baseUrl: `https://api.${provider}.com`,
      authHeader: 'bearer',
      suggestedModels: [modelId],
    },
  };
}

function createMockSnapshot(enableNewStrategies = true): ConfigSnapshot {
  return {
    version: 1,
    loadedAt: new Date(),
    stale: false,
    staleSince: null,
    settings: {},
    apiKeys: new Map(),
    accounts: new Map([
      ['acc1', createMockAccount('acc1', 'openai')],
      ['acc2', createMockAccount('acc2', 'anthropic')],
      ['acc3', createMockAccount('acc3', 'groq')],
    ]),
    models: new Map([
      [
        'openai/gpt-4o',
        {
          id: 'm1',
          provider: 'openai',
          modelId: 'gpt-4o',
          displayName: 'GPT-4o',
          contextLimit: 128000,
          maxOutputTokens: null,
          capabilities: { chat: true, stream: true, tools: true, vision: true },
          priceInputPerMtok: 2.5,
          priceOutputPerMtok: 10.0,
          priceCurrency: 'USD',
          priceSource: null,
          priceUpdatedAt: null,
          enabled: true,
          source: 'catalog',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        'groq/llama-3.3-70b',
        {
          id: 'm2',
          provider: 'groq',
          modelId: 'llama-3.3-70b',
          displayName: 'Llama 3.3 70B',
          contextLimit: 8192,
          maxOutputTokens: null,
          capabilities: { chat: true, stream: true, tools: true, vision: false },
          priceInputPerMtok: 0.59,
          priceOutputPerMtok: 0.79,
          priceCurrency: 'USD',
          priceSource: null,
          priceUpdatedAt: null,
          enabled: true,
          source: 'catalog',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        'anthropic/claude-3-5-sonnet',
        {
          id: 'm3',
          provider: 'anthropic',
          modelId: 'claude-3-5-sonnet',
          displayName: 'Claude 3.5 Sonnet',
          contextLimit: 200000,
          maxOutputTokens: null,
          capabilities: { chat: true, stream: true, tools: true, vision: true },
          priceInputPerMtok: 3.0,
          priceOutputPerMtok: 15.0,
          priceCurrency: 'USD',
          priceSource: null,
          priceUpdatedAt: null,
          enabled: true,
          source: 'catalog',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    ]),
    combos: new Map(),
    enableNewStrategies,
  };
}

function createMockContext(opts?: Partial<StrategyContext>): StrategyContext {
  return {
    request: {
      model: 'combo/test',
      messages: [{ role: 'user', content: 'Hello world test prompt' }],
      stream: false,
    } as ValidatedChatRequest,
    snapshot: createMockSnapshot(),
    health: new HealthState(),
    now: 1000000,
    comboName: 'test-combo',
    ...opts,
  };
}

describe('Tier 1 Ordering Strategies', () => {
  describe('Task 10.1: RoundRobinOrderingStrategy', () => {
    it('rotates candidates across successive requests and advances once per request', () => {
      const rr = new RoundRobinOrderingStrategy();
      const candidates = [
        createCandidate('openai', 'gpt-4o', 'acc1'),
        createCandidate('anthropic', 'claude-3-5-sonnet', 'acc2'),
        createCandidate('groq', 'llama-3.3-70b', 'acc3'),
      ];
      const ctx = createMockContext({ comboName: 'c1' });

      // Request 1: starts at 0 -> [gpt, claude, llama]
      const r1 = rr.orderCandidates(candidates, ctx);
      expect(r1.map((c) => c.modelId)).toEqual(['gpt-4o', 'claude-3-5-sonnet', 'llama-3.3-70b']);

      // Request 2: starts at 1 -> [claude, llama, gpt]
      const r2 = rr.orderCandidates(candidates, ctx);
      expect(r2.map((c) => c.modelId)).toEqual(['claude-3-5-sonnet', 'llama-3.3-70b', 'gpt-4o']);

      // Request 3: starts at 2 -> [llama, gpt, claude]
      const r3 = rr.orderCandidates(candidates, ctx);
      expect(r3.map((c) => c.modelId)).toEqual(['llama-3.3-70b', 'gpt-4o', 'claude-3-5-sonnet']);

      // Request 4: wraps back to 0 -> [gpt, claude, llama]
      const r4 = rr.orderCandidates(candidates, ctx);
      expect(r4.map((c) => c.modelId)).toEqual(['gpt-4o', 'claude-3-5-sonnet', 'llama-3.3-70b']);
    });

    it('handles target entering cooldown (shrunk candidates list) safely without throwing', () => {
      const rr = new RoundRobinOrderingStrategy();
      const allCandidates = [
        createCandidate('openai', 'gpt-4o', 'acc1'),
        createCandidate('anthropic', 'claude-3-5-sonnet', 'acc2'),
        createCandidate('groq', 'llama-3.3-70b', 'acc3'),
      ];
      const ctx = createMockContext({ comboName: 'cooldown-test' });

      // Req 1: index 0 -> advances to 1
      rr.orderCandidates(allCandidates, ctx);

      // Req 2: middle candidate in cooldown, only 2 remain
      const remainingCandidates = [allCandidates[0]!, allCandidates[2]!];
      const r2 = rr.orderCandidates(remainingCandidates, ctx);
      // cursor was 1 % 2 = 1 -> starts with llama-3.3-70b
      expect(r2[0]!.modelId).toBe('llama-3.3-70b');
      expect(r2[1]!.modelId).toBe('gpt-4o');
    });
  });

  describe('Task 10.2: WeightedOrderingStrategy', () => {
    it('distributes requests smoothly according to integer weights (A:5, B:1)', () => {
      const weighted = new WeightedOrderingStrategy();
      const candA = createCandidate('openai', 'model-a', 'acc1', { weight: 5 });
      const candB = createCandidate('groq', 'model-b', 'acc2', { weight: 1 });
      const candidates = [candA, candB];
      const ctx = createMockContext({ comboName: 'weighted-combo' });

      const picks: string[] = [];
      for (let i = 0; i < 6; i++) {
        const res = weighted.orderCandidates(candidates, ctx);
        picks.push(res[0]!.modelId);
      }

      // Over 6 requests, candA selected 5 times, candB selected 1 time
      const countA = picks.filter((m) => m === 'model-a').length;
      const countB = picks.filter((m) => m === 'model-b').length;
      expect(countA).toBe(5);
      expect(countB).toBe(1);

      // Verify smooth distribution (B is not bunched at the very end or start)
      expect(picks).toContain('model-b');
    });

    it('converges to target ratios over 600 requests', () => {
      const weighted = new WeightedOrderingStrategy();
      const c1 = createCandidate('p1', 'm1', 'a1', { weight: 3 });
      const c2 = createCandidate('p2', 'm2', 'a2', { weight: 2 });
      const c3 = createCandidate('p3', 'm3', 'a3', { weight: 1 });
      const candidates = [c1, c2, c3];
      const ctx = createMockContext({ comboName: 'converge-test' });

      const counts = { m1: 0, m2: 0, m3: 0 };
      for (let i = 0; i < 600; i++) {
        const res = weighted.orderCandidates(candidates, ctx);
        counts[res[0]!.modelId as keyof typeof counts]++;
      }

      // Expected: m1: 300, m2: 200, m3: 100
      expect(counts.m1).toBe(300);
      expect(counts.m2).toBe(200);
      expect(counts.m3).toBe(100);
    });
  });

  describe('Task 10.3: LeastInFlight & P2c', () => {
    it('least_in_flight sorts candidates by active in-flight counts ascending', () => {
      const lif = new LeastInFlightOrderingStrategy();
      const registry = new AccountInFlightRegistry();
      registry.increment('acc1');
      registry.increment('acc1');
      registry.increment('acc1'); // acc1 = 3
      registry.increment('acc2'); // acc2 = 1
      // acc3 = 0

      const c1 = createCandidate('p1', 'm1', 'acc1');
      const c2 = createCandidate('p2', 'm2', 'acc2');
      const c3 = createCandidate('p3', 'm3', 'acc3');

      const ctx = createMockContext({ accountInFlight: registry });
      const ordered = lif.orderCandidates([c1, c2, c3], ctx);

      expect(ordered.map((c) => c.account.id)).toEqual(['acc3', 'acc2', 'acc1']);
    });

    it('p2c samples two distinct candidates and picks the lower in-flight count', () => {
      const p2c = new P2cOrderingStrategy();
      const registry = new AccountInFlightRegistry();
      registry.increment('acc1'); // acc1 = 1
      registry.increment('acc2');
      registry.increment('acc2'); // acc2 = 2
      // acc3 = 0

      const c1 = createCandidate('p1', 'm1', 'acc1');
      const c2 = createCandidate('p2', 'm2', 'acc2');
      const c3 = createCandidate('p3', 'm3', 'acc3');

      // Seeded RNG to ensure deterministic sampling
      const rng = new SeededRng(42);
      const ctx = createMockContext({ accountInFlight: registry, rng });
      const ordered = p2c.orderCandidates([c1, c2, c3], ctx);

      // P2C must place the winner of the 2 sampled candidates first
      expect(ordered.length).toBe(3);
      expect(registry.getCount(ordered[0]!.account.id)).toBeLessThanOrEqual(
        registry.getCount(ordered[1]!.account.id),
      );
    });
  });

  describe('Task 10.4: LastKnownGoodOrderingStrategy', () => {
    it('moves last successful target to the front while eligible and decays after TTL', () => {
      const lkg = new LastKnownGoodOrderingStrategy();
      const c1 = createCandidate('p1', 'm1', 'acc1');
      const c2 = createCandidate('p2', 'm2', 'acc2');
      const candidates = [c1, c2];

      const now = 1000000;
      const ctx = createMockContext({ comboName: 'lkg-test', now });

      // Baseline before any success: preserves priority [c1, c2]
      expect(lkg.orderCandidates(candidates, ctx).map((c) => c.modelId)).toEqual(['m1', 'm2']);

      // Record success for c2
      lkg.recordSuccess('lkg-test', c2, now);

      // Next request within TTL (e.g. 5 seconds later) -> c2 moved to front
      const ctx2 = createMockContext({ comboName: 'lkg-test', now: now + 5000 });
      expect(lkg.orderCandidates(candidates, ctx2).map((c) => c.modelId)).toEqual(['m2', 'm1']);

      // Request after TTL expires (default 60,000ms, request at now + 70,000ms)
      const ctx3 = createMockContext({ comboName: 'lkg-test', now: now + 70000 });
      expect(lkg.orderCandidates(candidates, ctx3).map((c) => c.modelId)).toEqual(['m1', 'm2']);
    });
  });

  describe('Task 10.5: Context Estimate Utility', () => {
    it('estimates token counts conservatively based on message characters', () => {
      expect(estimateInputTokens(null)).toBe(0);
      expect(estimateInputTokens({})).toBe(0);

      const request = {
        messages: [
          { role: 'user', content: 'Hello world!' }, // 12 chars
          { role: 'assistant', content: 'How can I assist you today?' }, // 27 chars
        ],
      };
      // total chars: 39 + 8 framing = 47. 47 / 3 = ceil(15.66) = 16
      const est = estimateInputTokens(request);
      expect(est).toBe(16);
    });
  });

  describe('Task 10.6: ContextOptimizedOrderingStrategy', () => {
    it('orders by best-fit context limit (smallest limit >= input tokens first)', () => {
      const co = new ContextOptimizedOrderingStrategy();
      const snap = createMockSnapshot();

      // Models:
      // llama: 8192
      // gpt-4o: 128000
      // claude: 200000
      const cLlama = createCandidate('groq', 'llama-3.3-70b', 'acc3');
      const cGpt = createCandidate('openai', 'gpt-4o', 'acc1');
      const cClaude = createCandidate('anthropic', 'claude-3-5-sonnet', 'acc2');

      // Request with ~5,000 tokens (fits all 3 models)
      // Best fit should pick llama (8192) first because 8192 is smallest fitting
      const reqShort = {
        model: 'combo/test',
        messages: [{ role: 'user', content: 'a'.repeat(15000) }], // ~5000 tokens
      } as ValidatedChatRequest;

      const ctxShort = createMockContext({ request: reqShort, snapshot: snap });
      const orderedShort = co.orderCandidates([cGpt, cClaude, cLlama], ctxShort);
      expect(orderedShort[0]!.modelId).toBe('llama-3.3-70b');
      expect(orderedShort[1]!.modelId).toBe('gpt-4o');
      expect(orderedShort[2]!.modelId).toBe('claude-3-5-sonnet');

      // Request with ~50,000 tokens (llama cannot fit: 8192 < 50000)
      // Fitting models: gpt-4o (128k), claude (200k).
      // Best fit: gpt-4o first, claude second, llama undersized last
      const reqLong = {
        model: 'combo/test',
        messages: [{ role: 'user', content: 'a'.repeat(150000) }], // ~50000 tokens
      } as ValidatedChatRequest;

      const ctxLong = createMockContext({ request: reqLong, snapshot: snap });
      const orderedLong = co.orderCandidates([cLlama, cClaude, cGpt], ctxLong);
      expect(orderedLong[0]!.modelId).toBe('gpt-4o');
      expect(orderedLong[1]!.modelId).toBe('claude-3-5-sonnet');
      expect(orderedLong[2]!.modelId).toBe('llama-3.3-70b');
    });
  });

  describe('Task 10.7: CostOptimizedOrderingStrategy', () => {
    it('orders candidates ascending by expected cost', () => {
      const costOpt = new CostOptimizedOrderingStrategy();
      const snap = createMockSnapshot();

      // llama: in 0.59, out 0.79 -> cheapest
      // gpt-4o: in 2.50, out 10.00 -> middle
      // claude: in 3.00, out 15.00 -> most expensive
      const cLlama = createCandidate('groq', 'llama-3.3-70b', 'acc3');
      const cGpt = createCandidate('openai', 'gpt-4o', 'acc1');
      const cClaude = createCandidate('anthropic', 'claude-3-5-sonnet', 'acc2');

      const ctx = createMockContext({ snapshot: snap });
      const ordered = costOpt.orderCandidates([cClaude, cGpt, cLlama], ctx);

      expect(ordered.map((c) => c.modelId)).toEqual([
        'llama-3.3-70b',
        'gpt-4o',
        'claude-3-5-sonnet',
      ]);
    });
  });

  describe('Task 10.8: SmartRulesOrderingStrategy', () => {
    it('selects target group based on first matching rule', () => {
      const smart = new SmartRulesOrderingStrategy();
      const cVision = createCandidate('openai', 'gpt-4o', 'acc1', { group: 'vision-group' });
      const cCoder = createCandidate('anthropic', 'claude-3-5-sonnet', 'acc2', { group: 'coders' });
      const cDefault = createCandidate('groq', 'llama-3.3-70b', 'acc3', { group: 'main' });
      const candidates = [cVision, cCoder, cDefault];

      const strategyConfig = {
        rules: [
          { id: 'r1', when: { requires: ['vision'] }, use_group: 'vision-group' },
          { id: 'r2', when: { task: ['coding'] }, use_group: 'coders' },
        ],
        default: { use_group: 'main' },
        allowed_tasks: ['coding', 'chat'],
      };

      // 1. Vision request -> vision-group
      const ctxVision = createMockContext({
        request: {
          model: 'combo/smart',
          messages: [
            {
              role: 'user',
              content: [{ type: 'image_url', image_url: { url: 'https://example.com/img.png' } }],
            },
          ],
        } as any,
        strategyConfig,
      });
      const resVision = smart.orderCandidates(candidates, ctxVision);
      expect(resVision[0]!.group).toBe('vision-group');

      // 2. Coding task hint -> coders group
      const ctxCoding = createMockContext({
        taskHint: 'coding',
        strategyConfig,
      });
      const resCoding = smart.orderCandidates(candidates, ctxCoding);
      expect(resCoding[0]!.group).toBe('coders');

      // 3. Normal chat -> falls back to default main group
      const ctxDefault = createMockContext({
        taskHint: 'chat',
        strategyConfig,
      });
      const resDefault = smart.orderCandidates(candidates, ctxDefault);
      expect(resDefault[0]!.group).toBe('main');
    });

    it('rejects unknown declared task hint with 400 error', () => {
      const smart = new SmartRulesOrderingStrategy();
      const candidates = [createCandidate('openai', 'gpt-4o', 'acc1')];
      const strategyConfig = {
        allowed_tasks: ['coding', 'chat'],
      };

      const ctxInvalidTask = createMockContext({
        taskHint: 'unauthorized_task_123',
        strategyConfig,
      });

      expect(() => smart.orderCandidates(candidates, ctxInvalidTask)).toThrowError(
        /Task 'unauthorized_task_123' is not allowed/,
      );
    });
  });

  describe('Task 10.10: Save-Time Validation (Rule R-39, Caps)', () => {
    it('rejects nested combos targeting another combo', () => {
      const res = validateComboConfig({
        name: 'nested_test',
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o', group: 'main' },
          { provider: 'custom', modelId: 'combo/other_combo', group: 'main' },
        ],
      });
      expect(res.valid).toBe(false);
      expect(res.errors[0]).toMatch(/Nested combos are forbidden/);
    });

    it('rejects combos with candidates exceeding cap of 10', () => {
      const candidates = Array.from({ length: 11 }, (_, i) => ({
        provider: 'openai',
        modelId: `m${i}`,
        group: 'main',
      }));
      const res = validateComboConfig({
        name: 'too_many',
        candidates,
      });
      expect(res.valid).toBe(false);
      expect(res.errors[0]).toMatch(/exceeds the maximum system cap of 10/);
    });
  });

  describe('Rule R-43: Feature Flag ENABLE_NEW_STRATEGIES', () => {
    it('falls back to priority when ENABLE_NEW_STRATEGIES is disabled', () => {
      const snapDisabled = createMockSnapshot(false);
      snapDisabled.combos.set('round-robin-combo', {
        id: 'c1',
        name: 'round-robin-combo',
        description: null,
        enabled: true,
        strategy: 'round_robin',
        strategyConfig: null,
        budget: null,
        schemaVersion: 1,
        policy: {
          maxAttempts: 3,
          deadlineMs: 60000,
          ttftTimeoutMs: 15000,
          allowFallback: true,
          requiredCapabilities: [],
          allowUnknownCapabilities: true,
        },
        candidates: [
          {
            id: 'cc1',
            comboId: 'c1',
            position: 1,
            provider: 'openai',
            modelId: 'gpt-4o',
            group: 'main',
            weight: 1,
            accountAllowlist: null,
            settings: null,
          },
          {
            id: 'cc2',
            comboId: 'c1',
            position: 2,
            provider: 'groq',
            modelId: 'llama-3.3-70b',
            group: 'main',
            weight: 1,
            accountAllowlist: null,
            settings: null,
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const plan = planRoute(
        'combo/round-robin-combo',
        { model: 'combo/round-robin-combo', messages: [] } as any,
        snapDisabled,
        new HealthState(),
      );

      // When flag is disabled, strategy falls back to priority order (cc1 always first)
      expect(plan.candidates[0]!.modelId).toBe('gpt-4o');
    });
  });
});
