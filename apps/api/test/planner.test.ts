import { describe, expect, it } from 'vitest';
import { Secret } from '@manifold/shared';
import { GatewayError } from '../src/middleware/gateway-error.js';
import { HealthState } from '../src/services/health-state.js';
import { planRoute } from '../src/services/planner.js';
import type { ConfigSnapshot, DecryptedAccount } from '../src/snapshot/manager.js';
import type { ValidatedChatRequest } from '../src/routes/v1/validation.js';

function createAccount(
  id: string,
  provider: string,
  priority = 1,
  enabled = true,
): DecryptedAccount {
  return {
    id,
    provider,
    label: `Account ${id}`,
    credentials: Secret.from('test-key'),
    encKeyVersion: 'v1',
    priority,
    enabled,
    status: 'active',
    lastCheckedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function createSnapshot(): ConfigSnapshot {
  return {
    version: 1,
    loadedAt: new Date(),
    stale: false,
    staleSince: null,
    settings: { environment: 'dev' },
    apiKeys: new Map(),
    accounts: new Map([
      ['acc_o1', createAccount('acc_o1', 'openai', 1)],
      ['acc_o2', createAccount('acc_o2', 'openai', 2)],
      ['acc_g1', createAccount('acc_g1', 'groq', 1)],
      ['acc_r1', createAccount('acc_r1', 'openrouter', 1)],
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
          id: 'm2',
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
        'deepseek/deepseek-chat',
        {
          id: 'm3',
          provider: 'deepseek',
          modelId: 'deepseek-chat',
          displayName: 'DeepSeek Chat',
          contextLimit: 64000,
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
        'openrouter/meta-llama/llama-3.3-70b-instruct',
        {
          id: 'm4',
          provider: 'openrouter',
          modelId: 'meta-llama/llama-3.3-70b-instruct',
          displayName: 'Llama via OpenRouter',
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
        'groq/gpt-4o', // duplicate modelId to test ambiguous bare model
        {
          id: 'm5',
          provider: 'groq',
          modelId: 'gpt-4o',
          displayName: 'GPT-4o clone',
          contextLimit: 8000,
          maxOutputTokens: null,
          capabilities: { chat: true, stream: true, tools: false, vision: false },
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
        'smart-fallback',
        {
          id: 'cb1',
          name: 'smart-fallback',
          description: 'Smart fallback combo',
          enabled: true,
          strategy: 'fallback',
          strategyConfig: null,
          budget: null,
          schemaVersion: 1,
          policy: {
            maxAttempts: 3,
            deadlineMs: 45000,
            ttftTimeoutMs: 10000,
            allowFallback: true,
            requiredCapabilities: ['chat'],
            allowUnknownCapabilities: false,
          },
          createdAt: new Date(),
          updatedAt: new Date(),
          candidates: [
            {
              id: 'c1',
              comboId: 'cb1',
              group: 'main',
              position: 0,
              provider: 'openai',
              modelId: 'gpt-4o',
              weight: null,
              accountAllowlist: ['acc_o1'],
              settings: null,
            },
            {
              id: 'c2',
              comboId: 'cb1',
              group: 'main',
              position: 1,
              provider: 'groq',
              modelId: 'llama-3.3-70b-versatile',
              weight: null,
              accountAllowlist: null,
              settings: null,
            },
          ],
        },
      ],
      [
        'strict-combo',
        {
          id: 'cb2',
          name: 'strict-combo',
          description: 'No fallback combo',
          enabled: true,
          strategy: 'fallback',
          strategyConfig: null,
          budget: null,
          schemaVersion: 1,
          policy: {
            maxAttempts: 1,
            deadlineMs: 30000,
            ttftTimeoutMs: 5000,
            allowFallback: false,
            requiredCapabilities: ['chat'],
            allowUnknownCapabilities: false,
          },
          createdAt: new Date(),
          updatedAt: new Date(),
          candidates: [
            {
              id: 'c3',
              comboId: 'cb2',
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
  };
}

const baseRequest: ValidatedChatRequest = {
  model: 'dummy',
  messages: [{ role: 'user', content: 'Hello' }],
};

describe('Pure Planner (§6.4, §6.7, Task 4.5)', () => {
  it('resolves direct model and orders accounts by priority', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    const plan = planRoute('openai/gpt-4o', baseRequest, snapshot, health);

    expect(plan.type).toBe('direct');
    expect(plan.canonicalName).toBe('openai/gpt-4o');
    expect(plan.candidates.length).toBe(2);
    expect(plan.candidates[0]?.account.id).toBe('acc_o1');
    expect(plan.candidates[1]?.account.id).toBe('acc_o2');
  });

  it('splits slash-containing model IDs on first slash only (§6.4)', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    const plan = planRoute(
      'openrouter/meta-llama/llama-3.3-70b-instruct',
      baseRequest,
      snapshot,
      health,
    );

    expect(plan.type).toBe('direct');
    expect(plan.canonicalName).toBe('openrouter/meta-llama/llama-3.3-70b-instruct');
    expect(plan.candidates[0]?.provider).toBe('openrouter');
    expect(plan.candidates[0]?.modelId).toBe('meta-llama/llama-3.3-70b-instruct');
  });

  it('resolves unique bare model ID', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    const plan = planRoute('llama-3.3-70b-versatile', baseRequest, snapshot, health);

    expect(plan.type).toBe('direct');
    expect(plan.canonicalName).toBe('groq/llama-3.3-70b-versatile');
    expect(plan.candidates[0]?.provider).toBe('groq');
  });

  it('rejects ambiguous bare model ID with 400 and candidate list (§6.4)', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    expect(() => planRoute('gpt-4o', baseRequest, snapshot, health)).toThrowError(GatewayError);
    try {
      planRoute('gpt-4o', baseRequest, snapshot, health);
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(400);
      expect(gErr.code).toBe('ambiguous_model');
      expect(gErr.message).toContain('openai/gpt-4o');
      expect(gErr.message).toContain('groq/gpt-4o');
    }
  });

  it('rejects unknown model with 404', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    expect(() => planRoute('nonexistent-model', baseRequest, snapshot, health)).toThrowError(
      GatewayError,
    );
  });

  it('resolves combo in candidate position order and honors accountAllowlist', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    const plan = planRoute('combo/smart-fallback', baseRequest, snapshot, health);

    expect(plan.type).toBe('combo');
    expect(plan.canonicalName).toBe('combo/smart-fallback');
    expect(plan.candidates.length).toBe(2);
    // Candidate 1: openai/gpt-4o restricted to acc_o1
    expect(plan.candidates[0]?.provider).toBe('openai');
    expect(plan.candidates[0]?.account.id).toBe('acc_o1');
    // Candidate 2: groq/llama-3.3-70b-versatile -> acc_g1
    expect(plan.candidates[1]?.provider).toBe('groq');
    expect(plan.candidates[1]?.account.id).toBe('acc_g1');
  });

  it('excludes accounts in cooldown and uses next healthy account', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    // Put acc_o1 into cooldown
    health.recordRateLimit('acc_o1', 60);

    const plan = planRoute('openai/gpt-4o', baseRequest, snapshot, health);

    // Only acc_o2 is available
    expect(plan.candidates.length).toBe(1);
    expect(plan.candidates[0]?.account.id).toBe('acc_o2');
  });

  it('returns 429 all_candidates_rate_limited when all accounts are in cooldown', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    health.recordRateLimit('acc_o1', 30);
    health.recordRateLimit('acc_o2', 30);

    expect(() => planRoute('openai/gpt-4o', baseRequest, snapshot, health)).toThrowError(
      GatewayError,
    );
    try {
      planRoute('openai/gpt-4o', baseRequest, snapshot, health);
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(429);
      expect(gErr.code).toBe('all_candidates_rate_limited');
      expect(gErr.retryAfter).toBe(30);
    }
  });

  it('enforces capabilities: rejects tools on model with tools=false', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    const toolRequest: ValidatedChatRequest = {
      ...baseRequest,
      tools: [{ type: 'function', function: { name: 'test_func' } }],
    };

    expect(() => planRoute('groq/gpt-4o', toolRequest, snapshot, health)).toThrowError(
      GatewayError,
    );

    try {
      planRoute('groq/gpt-4o', toolRequest, snapshot, health);
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(400);
      expect(gErr.code).toBe('unsupported_capability');
      expect(gErr.param).toBe('tools');
    }
  });

  it('enforces key scopes on models and combos (§6.10, Task 4.10)', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    // Allowed only groq
    const scope = { allowedModels: ['groq/llama-3.3-70b-versatile'] };

    // Requesting openai -> 403 forbidden_model
    expect(() =>
      planRoute('openai/gpt-4o', baseRequest, snapshot, health, { keyScope: scope }),
    ).toThrowError(GatewayError);

    try {
      planRoute('openai/gpt-4o', baseRequest, snapshot, health, { keyScope: scope });
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(403);
      expect(gErr.code).toBe('forbidden_model');
    }

    // Requesting allowed groq model succeeds
    const plan = planRoute('groq/llama-3.3-70b-versatile', baseRequest, snapshot, health, {
      keyScope: scope,
    });
    expect(plan.canonicalName).toBe('groq/llama-3.3-70b-versatile');
  });

  it('honors noRetryHeader and combo allowFallback=false capping candidates to 1', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    // Direct model with noRetryHeader -> capped to 1 attempt
    const directPlan = planRoute('openai/gpt-4o', baseRequest, snapshot, health, {
      noRetryHeader: true,
    });
    expect(directPlan.candidates.length).toBe(1);

    // Combo with allowFallback=false -> capped to 1 attempt
    const comboPlan = planRoute('combo/strict-combo', baseRequest, snapshot, health);
    expect(comboPlan.candidates.length).toBe(1);
    expect(comboPlan.policy.allowFallback).toBe(false);
  });

  it('resolves bare model name with vendor prefix or dot/hyphen differences', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    // bare suffix match: "llama-3.3-70b-instruct" matches "openrouter/meta-llama/llama-3.3-70b-instruct"
    const plan1 = planRoute('llama-3.3-70b-instruct', baseRequest, snapshot, health);
    expect(plan1.canonicalName).toBe('openrouter/meta-llama/llama-3.3-70b-instruct');

    // dot/hyphen normalization: "llama-3-3-70b-instruct" matches "llama-3.3-70b-instruct"
    const plan2 = planRoute('llama-3-3-70b-instruct', baseRequest, snapshot, health);
    expect(plan2.canonicalName).toBe('openrouter/meta-llama/llama-3.3-70b-instruct');
  });

  it('prioritizes explicit combos over fuzzy vendor suffix or dot/hyphen model normalization', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    // In snapshot, add a combo named "claude-haiku-5-5"
    // Also add a discovered model "kilocode/anthropic/claude-haiku-5.5"
    snapshot.combos.set('claude-haiku-5-5', {
      id: 'combo-haiku',
      name: 'claude-haiku-5-5',
      enabled: true,
      strategy: 'fallback',
      policy: {
        maxAttempts: 2,
        deadlineMs: 30000,
        ttftTimeoutMs: 5000,
        allowFallback: true,
        requiredCapabilities: [],
        allowUnknownCapabilities: true,
      },
      candidates: [
        {
          id: 'cand-1',
          comboId: 'combo-haiku',
          group: 'main',
          position: 0,
          provider: 'groq',
          modelId: 'llama-3.1-8b-instant',
          weight: null,
          accountAllowlist: null,
          settings: null,
        },
      ],
    });

    snapshot.models.set('kilocode/anthropic/claude-haiku-5.5', {
      id: 'kilocode/anthropic/claude-haiku-5.5',
      provider: 'kilocode',
      modelId: 'anthropic/claude-haiku-5.5',
      displayName: 'Claude Haiku 5.5',
      contextLimit: null,
      maxOutputTokens: null,
      capabilities: { chat: true, stream: true, tools: true, vision: false },
      priceInputPerMtok: null,
      priceOutputPerMtok: null,
      priceCurrency: 'USD',
      priceSource: null,
      priceUpdatedAt: null,
      enabled: true,
      visible: true,
      apiFormat: 'chat_completions',
      supportedEndpoints: ['chat'],
      source: 'discovered',
      lastTestAt: null,
      lastTestStatus: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // When requesting "claude-haiku-5-5", it should route to the combo, NOT the fuzzy vendor model
    const plan = planRoute('claude-haiku-5-5', baseRequest, snapshot, health);
    expect(plan.canonicalName).toBe('combo/claude-haiku-5-5');
    expect(plan.candidates[0]?.provider).toBe('groq');
  });

  it('keeps distinct models on the same provider account in combo candidates list', () => {
    const snapshot = createSnapshot();
    const health = new HealthState();

    // Add a second model for groq in snapshot
    snapshot.models.set('groq/llama-3.1-8b-instant', {
      id: 'm_groq_8b',
      provider: 'groq',
      modelId: 'llama-3.1-8b-instant',
      displayName: 'Llama 3.1 8B',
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
    });

    // Create combo with 2 groq models using the same single groq account
    snapshot.combos.set('same-provider-combo', {
      id: 'cb_multi_model',
      name: 'same-provider-combo',
      description: 'Combo with multiple models from the same provider account',
      enabled: true,
      strategy: 'fallback',
      strategyConfig: null,
      budget: null,
      schemaVersion: 1,
      policy: {
        maxAttempts: 3,
        deadlineMs: 30000,
        ttftTimeoutMs: 5000,
        allowFallback: true,
        requiredCapabilities: ['chat'],
        allowUnknownCapabilities: true,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
      candidates: [
        {
          id: 'c_g1',
          comboId: 'cb_multi_model',
          group: 'main',
          position: 0,
          provider: 'groq',
          modelId: 'llama-3.3-70b-versatile',
          weight: null,
          accountAllowlist: ['acc_g1'],
          settings: null,
        },
        {
          id: 'c_g2',
          comboId: 'cb_multi_model',
          group: 'main',
          position: 1,
          provider: 'groq',
          modelId: 'llama-3.1-8b-instant',
          weight: null,
          accountAllowlist: ['acc_g1'],
          settings: null,
        },
      ],
    });

    const plan = planRoute('combo/same-provider-combo', baseRequest, snapshot, health);
    expect(plan.candidates.length).toBe(2);
    expect(plan.candidates[0]?.modelId).toBe('llama-3.3-70b-versatile');
    expect(plan.candidates[0]?.account.id).toBe('acc_g1');
    expect(plan.candidates[1]?.modelId).toBe('llama-3.1-8b-instant');
    expect(plan.candidates[1]?.account.id).toBe('acc_g1');
  });
});

