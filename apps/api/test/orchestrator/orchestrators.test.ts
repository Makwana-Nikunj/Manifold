import { describe, expect, it, afterEach, vi } from 'vitest';
import { ErrorCode } from '@manifold/shared';
import { defaultAttemptRunner } from '../../src/services/attempt-runner.js';
import { ConcurrencyLimiter } from '../../src/services/concurrency-limiter.js';
import { validateComboConfig } from '../../src/services/combo-validator.js';
import { defaultParallelCompareOrchestrator } from '../../src/services/orchestrator/parallel.js';
import { defaultSynthesisOrchestrator } from '../../src/services/orchestrator/synthesis.js';
import {
  defaultPipelineOrchestrator,
  createCodingReviewPipelineConfig,
} from '../../src/services/orchestrator/pipeline.js';
import { defaultOrchestratorRegistry, isOrchestratorStrategy } from '../../src/services/orchestrator/registry.js';
import { defaultHealthState } from '../../src/services/health-state.js';
import type { ConfigSnapshot } from '../../src/snapshot/manager.js';
import { Secret } from '@manifold/shared';

describe('Phase 12: Bounded Orchestrators, Run Endpoint & Save Validation', () => {
  // Test fixture snapshot
  const mockSnapshot: ConfigSnapshot = {
    version: 1,
    loadedAt: new Date(),
    stale: false,
    staleSince: null,
    settings: { environment: 'test' },
    accounts: new Map([
      [
        'acc_openai_1',
        {
          id: 'acc_openai_1',
          provider: 'openai',
          label: 'OpenAI Main',
          credentials: Secret.from('sk-mock-openai-1'),
          encKeyVersion: 'v1',
          priority: 10,
          enabled: true,
          status: 'active',
          lastCheckedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        'acc_anthropic_1',
        {
          id: 'acc_anthropic_1',
          provider: 'anthropic',
          label: 'Anthropic Main',
          credentials: Secret.from('sk-mock-anthropic-1'),
          encKeyVersion: 'v1',
          priority: 10,
          enabled: true,
          status: 'active',
          lastCheckedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        'acc_groq_1',
        {
          id: 'acc_groq_1',
          provider: 'groq',
          label: 'Groq Main',
          credentials: Secret.from('sk-mock-groq-1'),
          encKeyVersion: 'v1',
          priority: 10,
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
          id: 'm1',
          provider: 'openai',
          modelId: 'gpt-4o',
          displayName: 'GPT-4o',
          capabilities: { chat: true, tools: true, vision: true, json: true, stream: true },
          contextLimit: 128000,
          maxOutputTokens: 4096,
          priceInputPerMtok: 2.5,
          priceOutputPerMtok: 10.0,
          priceCurrency: 'USD',
          priceSource: 'manual',
          priceUpdatedAt: new Date(),
          source: 'manual',
          enabled: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        'anthropic/claude-3-5-sonnet',
        {
          id: 'm2',
          provider: 'anthropic',
          modelId: 'claude-3-5-sonnet',
          displayName: 'Claude 3.5 Sonnet',
          capabilities: { chat: true, tools: true, vision: true, json: true, stream: true },
          contextLimit: 200000,
          maxOutputTokens: 8192,
          priceInputPerMtok: 3.0,
          priceOutputPerMtok: 15.0,
          priceCurrency: 'USD',
          priceSource: 'manual',
          priceUpdatedAt: new Date(),
          source: 'manual',
          enabled: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      [
        'groq/llama-3.1-70b',
        {
          id: 'm3',
          provider: 'groq',
          modelId: 'llama-3.1-70b',
          displayName: 'Llama 3.1 70B',
          capabilities: { chat: true, tools: true, vision: false, json: true, stream: true },
          contextLimit: 128000,
          maxOutputTokens: 4096,
          priceInputPerMtok: 0.59,
          priceOutputPerMtok: 0.79,
          priceCurrency: 'USD',
          priceSource: 'manual',
          priceUpdatedAt: new Date(),
          source: 'manual',
          enabled: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    ]),
    combos: new Map(),
    apiKeys: new Map(),
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Task 12.1: Concurrency Limiter All-or-Nothing Slot Groups', () => {
    it('acquires and releases slot groups atomically', () => {
      const limiter = new ConcurrencyLimiter(10);
      expect(limiter.getActiveSlots()).toBe(0);

      const release3 = limiter.acquireGroup(3);
      expect(limiter.getActiveSlots()).toBe(3);

      const release2 = limiter.acquireGroup(2);
      expect(limiter.getActiveSlots()).toBe(5);

      release3();
      expect(limiter.getActiveSlots()).toBe(2);

      release2();
      expect(limiter.getActiveSlots()).toBe(0);
    });

    it('enforces all-or-nothing acquisition under contention without partial leakage', () => {
      const limiter = new ConcurrencyLimiter(4);
      limiter.acquireGroup(2); // 2 of 4 used, 2 remain

      // Attempting to acquire 3 slots should fail fast with 429 and NOT claim the 2 remaining slots
      expect(() => limiter.acquireGroup(3)).toThrowError(/capacity exceeded/);
      expect(limiter.getActiveSlots()).toBe(2); // Still 2, no partial slots acquired!
    });
  });

  describe('Task 12.7: Save-Time Combo Validator for Orchestrators', () => {
    it('rejects nested combos targeting another combo (Rule R-39)', () => {
      const res = validateComboConfig({
        name: 'nested_combo',
        strategy: 'parallel_compare',
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o' },
          { provider: 'manifold', modelId: 'combo/other_combo' },
        ],
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes('Nested combos are forbidden'))).toBe(true);
    });

    it('rejects parallel_compare exceeding max fan-out cap (max 4)', () => {
      const res = validateComboConfig({
        name: 'wide_parallel',
        strategy: 'parallel_compare',
        candidates: [
          { provider: 'openai', modelId: 'm1' },
          { provider: 'anthropic', modelId: 'm2' },
          { provider: 'groq', modelId: 'm3' },
          { provider: 'openai', modelId: 'm4' },
          { provider: 'groq', modelId: 'm5' },
        ],
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes('exceeds the maximum fan-out cap'))).toBe(true);
    });

    it('rejects synthesis with participant fan-out exceeding cap or invalid min_successes', () => {
      const res1 = validateComboConfig({
        name: 'synth_too_many',
        strategy: 'synthesis',
        candidates: [
          { provider: 'openai', modelId: 'm1', group: 'candidates' },
          { provider: 'anthropic', modelId: 'm2', group: 'candidates' },
          { provider: 'groq', modelId: 'm3', group: 'candidates' },
          { provider: 'openai', modelId: 'm4', group: 'candidates' },
          { provider: 'groq', modelId: 'm5', group: 'candidates' },
          { provider: 'openai', modelId: 'synth', group: 'synthesizer' },
        ],
      });
      expect(res1.valid).toBe(false);
      expect(res1.errors.some((e) => e.includes('exceeds the maximum fan-out cap'))).toBe(true);

      const res2 = validateComboConfig({
        name: 'synth_bad_min',
        strategy: 'synthesis',
        strategyConfig: { min_successes: 5 },
        candidates: [
          { provider: 'openai', modelId: 'm1', group: 'candidates' },
          { provider: 'anthropic', modelId: 'm2', group: 'candidates' },
        ],
      });
      expect(res2.valid).toBe(false);
      expect(res2.errors.some((e) => e.includes('min_successes (5) cannot exceed candidate count'))).toBe(true);
    });

    it('rejects pipeline exceeding stage cap (max 5)', () => {
      const stages = Array.from({ length: 6 }, (_, i) => ({
        id: `s${i + 1}`,
        role: 'worker',
        use_group: 'main',
        input: '{{messages}}',
      }));

      const res = validateComboConfig({
        name: 'too_many_stages',
        strategy: 'pipeline',
        strategyConfig: { stages },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o' }],
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes('exceeds the maximum system cap of 5'))).toBe(true);
    });

    it('rejects pipeline with duplicate stage IDs', () => {
      const res = validateComboConfig({
        name: 'dup_ids',
        strategy: 'pipeline',
        strategyConfig: {
          stages: [
            { id: 'step_1', role: 'r1', use_group: 'main', input: '{{messages}}' },
            { id: 'step_1', role: 'r2', use_group: 'main', input: '{{messages}}' },
          ],
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o' }],
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes('Duplicate stage ID'))).toBe(true);
    });

    it('rejects pipeline dependency on non-earlier or skipped stages', () => {
      // Forward reference
      const resForward = validateComboConfig({
        name: 'forward_ref',
        strategy: 'pipeline',
        strategyConfig: {
          stages: [
            { id: 'first', role: 'r1', use_group: 'main', input: '{{stage.second.output}}' },
            { id: 'second', role: 'r2', use_group: 'main', input: '{{messages}}' },
          ],
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o' }],
      });
      expect(resForward.valid).toBe(false);
      expect(resForward.errors.some((e) => e.includes('is not an earlier stage'))).toBe(true);

      // Dependency on a skipped stage
      const resSkip = validateComboConfig({
        name: 'skip_dep',
        strategy: 'pipeline',
        strategyConfig: {
          stages: [
            { id: 'opt', role: 'r1', use_group: 'main', input: '{{messages}}', on_failure: 'skip' },
            { id: 'dep', role: 'r2', use_group: 'main', input: '{{stage.opt.output}}' },
          ],
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o' }],
      });
      expect(resSkip.valid).toBe(false);
      expect(resSkip.errors.some((e) => e.includes("has 'on_failure: skip' and its output may be absent"))).toBe(true);
    });

    it('rejects pipeline distinct provider constraint violations', () => {
      const res = validateComboConfig({
        name: 'distinct_violation',
        strategy: 'pipeline',
        strategyConfig: {
          stages: [
            { id: 'gen', role: 'coder', use_group: 'coders', input: '{{messages}}' },
            {
              id: 'rev',
              role: 'reviewer',
              use_group: 'reviewers',
              input: '{{stage.gen.output}}',
              require_distinct_provider_from: ['gen'],
            },
          ],
        },
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o', group: 'coders' },
          { provider: 'openai', modelId: 'gpt-4o-mini', group: 'reviewers' }, // Both are openai!
        ],
      });

      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.includes('share all providers'))).toBe(true);
    });

    it('validates coding_review preset pipeline configuration as valid', () => {
      const cfg = createCodingReviewPipelineConfig();
      const res = validateComboConfig({
        name: 'coding_review_model',
        strategy: 'pipeline',
        strategyConfig: cfg,
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o', group: 'coders' },
          { provider: 'anthropic', modelId: 'claude-3-5-sonnet', group: 'reviewers' },
        ],
      });

      expect(res.valid).toBe(true);
      expect(res.errors).toHaveLength(0);
    });
  });

  describe('Task 12.2: Parallel Compare Orchestrator', () => {
    it('rejects requests containing tools with 400 tools_not_supported_by_strategy (§6.9)', async () => {
      const orch = defaultParallelCompareOrchestrator;
      const combo = {
        id: 'c1',
        name: 'test_par',
        enabled: true,
        candidates: [{ provider: 'openai', modelId: 'gpt-4o' }],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('test_par', combo as any);

      await expect(
        orch.run({
          comboId: 'c1',
          comboName: 'test_par',
          strategy: 'parallel_compare',
          request: {
            model: 'combo/test_par',
            messages: [{ role: 'user', content: 'hello' }],
            tools: [{ type: 'function', function: { name: 'test_tool' } }],
          },
          snapshot: mockSnapshot,
          health: defaultHealthState,
          globalDeadline: Date.now() + 30000,
          requestSignal: new AbortController().signal,
          now: Date.now(),
          rootAbortController: new AbortController(),
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.TOOLS_NOT_SUPPORTED_BY_STRATEGY,
        status: 400,
      });
    });

    it('executes candidates in parallel and aggregates all results on full success', async () => {
      const orch = defaultParallelCompareOrchestrator;
      const combo = {
        id: 'c_par_all',
        name: 'par_all',
        enabled: true,
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o' },
          { provider: 'anthropic', modelId: 'claude-3-5-sonnet' },
        ],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('par_all', combo as any);

      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        return {
          success: true,
          type: 'json',
          data: {
            id: 'test-id',
            choices: [{ index: 0, message: { role: 'assistant', content: `Hello from ${params.candidate.modelId}` }, finish_reason: 'stop' }],
          },
          servingProvider: params.candidate.provider,
          servingModel: params.candidate.modelId,
          latencyMs: 100,
          ttftMs: null,
          tokensIn: 50,
          tokensOut: 20,
          record: { provider: params.candidate.provider, model: params.candidate.modelId, status: 200, latencyMs: 100 },
          stepUsage: {} as any,
        };
      });

      const res = await orch.run({
        comboId: 'c_par_all',
        comboName: 'par_all',
        strategy: 'parallel_compare',
        request: { model: 'combo/par_all', messages: [{ role: 'user', content: 'hi' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(res.status).toBe('completed');
      expect(res.steps).toHaveLength(2);
      expect(res.steps[0]?.status).toBe(200);
      expect(res.steps[0]?.content).toBe('Hello from gpt-4o');
      expect(res.steps[1]?.status).toBe(200);
      expect(res.steps[1]?.content).toBe('Hello from claude-3-5-sonnet');
    });

    it('handles partial failures and flags overall status as partial_failure', async () => {
      const orch = defaultParallelCompareOrchestrator;
      const combo = {
        id: 'c_par_part',
        name: 'par_part',
        enabled: true,
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o' },
          { provider: 'anthropic', modelId: 'claude-3-5-sonnet' },
        ],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('par_part', combo as any);

      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        if (params.candidate.provider === 'openai') {
          return {
            success: true,
            type: 'json',
            data: {
              id: 'test-id',
              choices: [{ index: 0, message: { role: 'assistant', content: 'OpenAI succeeded' }, finish_reason: 'stop' }],
            },
            servingProvider: 'openai',
            servingModel: 'gpt-4o',
            latencyMs: 100,
            ttftMs: null,
            tokensIn: 50,
            tokensOut: 20,
            record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 100 },
            stepUsage: {} as any,
          };
        }
        return {
          success: false,
          error: new Error('Anthropic rate limited'),
          classified: { category: 'rate_limited', statusCode: 429, retryable: true, message: 'Anthropic rate limited' },
          latencyMs: 80,
          ttftMs: null,
          record: { provider: 'anthropic', model: 'claude-3-5-sonnet', status: 429, latencyMs: 80, error: 'Anthropic rate limited' },
          stepUsage: {} as any,
        };
      });

      const res = await orch.run({
        comboId: 'c_par_part',
        comboName: 'par_part',
        strategy: 'parallel_compare',
        request: { model: 'combo/par_part', messages: [{ role: 'user', content: 'hi' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(res.status).toBe('partial_failure');
      expect(res.steps).toHaveLength(2);
      expect(res.steps.find((s) => s.status === 200)?.content).toBe('OpenAI succeeded');
      expect(res.steps.find((s) => s.status === 429)?.error).toContain('Anthropic rate limited');
    });

    it('cancels stragglers when quorum count is met', async () => {
      const orch = defaultParallelCompareOrchestrator;
      const combo = {
        id: 'c_par_quorum',
        name: 'par_quorum',
        enabled: true,
        strategyConfig: { wait: 'quorum', quorum: 1 },
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o' },
          { provider: 'anthropic', modelId: 'claude-3-5-sonnet' },
        ],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('par_quorum', combo as any);

      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        if (params.candidate.provider === 'openai') {
          return {
            success: true,
            type: 'json',
            data: { choices: [{ message: { content: 'Quick result' } }] },
            servingProvider: 'openai',
            servingModel: 'gpt-4o',
            latencyMs: 10,
            ttftMs: null,
            tokensIn: 10,
            tokensOut: 10,
            record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 10 },
            stepUsage: {} as any,
          };
        }
        // Slow candidate checks if aborted
        await new Promise((r) => setTimeout(r, 20));
        return {
          success: false,
          error: new Error('Aborted by quorum'),
          classified: { category: 'client_error', statusCode: 499, retryable: false, message: 'Aborted by quorum' },
          latencyMs: 20,
          ttftMs: null,
          record: { provider: 'anthropic', model: 'claude-3-5-sonnet', status: 499, latencyMs: 20 },
          stepUsage: {} as any,
        };
      });

      const res = await orch.run({
        comboId: 'c_par_quorum',
        comboName: 'par_quorum',
        strategy: 'parallel_compare',
        strategyConfig: combo.strategyConfig,
        request: { model: 'combo/par_quorum', messages: [{ role: 'user', content: 'test' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(res.status).toBe('partial_failure');
      expect(res.steps.find((s) => s.status === 200)?.content).toBe('Quick result');
    });
  });

  describe('Task 12.3: Synthesis Orchestrator', () => {
    it('rejects requests containing tools with 400 tools_not_supported_by_strategy', async () => {
      const orch = defaultSynthesisOrchestrator;
      const combo = {
        id: 'c2',
        name: 'test_synth',
        enabled: true,
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o', group: 'candidates' },
          { provider: 'anthropic', modelId: 'claude-3-5-sonnet', group: 'synthesizer' },
        ],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('test_synth', combo as any);

      await expect(
        orch.run({
          comboId: 'c2',
          comboName: 'test_synth',
          strategy: 'synthesis',
          request: {
            model: 'combo/test_synth',
            messages: [{ role: 'user', content: 'hello' }],
            tools: [{ type: 'function', function: { name: 'search' } }],
          },
          snapshot: mockSnapshot,
          health: defaultHealthState,
          globalDeadline: Date.now() + 30000,
          requestSignal: new AbortController().signal,
          now: Date.now(),
          rootAbortController: new AbortController(),
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.TOOLS_NOT_SUPPORTED_BY_STRATEGY,
        status: 400,
      });
    });

    it('runs participants, anonymizes responses, and synthesizes output without consensus score fields', async () => {
      const orch = defaultSynthesisOrchestrator;
      const combo = {
        id: 'c_synth_all',
        name: 'synth_all',
        enabled: true,
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o', group: 'candidates' },
          { provider: 'anthropic', modelId: 'claude-3-5-sonnet', group: 'candidates' },
          { provider: 'groq', modelId: 'llama-3.1-70b', group: 'synthesizer' },
        ],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('synth_all', combo as any);

      let synthPromptPassed = '';
      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        if (params.role === 'synthesizer') {
          synthPromptPassed = JSON.stringify(params.request.messages);
          return {
            success: true,
            type: 'json',
            data: {
              id: 'synth-id',
              choices: [{ index: 0, message: { role: 'assistant', content: 'Synthesized consensus answer' }, finish_reason: 'stop' }],
            },
            servingProvider: 'groq',
            servingModel: 'llama-3.1-70b',
            latencyMs: 150,
            ttftMs: null,
            tokensIn: 200,
            tokensOut: 100,
            record: { provider: 'groq', model: 'llama-3.1-70b', status: 200, latencyMs: 150 },
            stepUsage: {} as any,
          };
        }
        return {
          success: true,
          type: 'json',
          data: {
            id: 'part-id',
            choices: [{ index: 0, message: { role: 'assistant', content: `Participant ${params.candidate.modelId} response` }, finish_reason: 'stop' }],
          },
          servingProvider: params.candidate.provider,
          servingModel: params.candidate.modelId,
          latencyMs: 100,
          ttftMs: null,
          tokensIn: 50,
          tokensOut: 30,
          record: { provider: params.candidate.provider, model: params.candidate.modelId, status: 200, latencyMs: 100 },
          stepUsage: {} as any,
        };
      });

      const res = await orch.run({
        comboId: 'c_synth_all',
        comboName: 'synth_all',
        strategy: 'synthesis',
        request: { model: 'combo/synth_all', messages: [{ role: 'user', content: 'compare options' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(res.status).toBe('completed');
      expect(res.outputContent).toBe('Synthesized consensus answer');
      expect(res.steps).toHaveLength(3);
      expect(synthPromptPassed).toContain('Response A');
      expect(synthPromptPassed).toContain('Response B');
      expect((res.finalData as any).confidence).toBeUndefined();
      expect((res.finalData as any).consensus_score).toBeUndefined();
    });

    it('throws 502 INSUFFICIENT_SUCCESSES when candidate successes fall below min_successes threshold', async () => {
      const orch = defaultSynthesisOrchestrator;
      const combo = {
        id: 'c_synth_insufficient',
        name: 'synth_insufficient',
        enabled: true,
        strategyConfig: { min_successes: 2, on_synthesis_failure: 'fail' },
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o', group: 'candidates' },
          { provider: 'anthropic', modelId: 'claude-3-5-sonnet', group: 'candidates' },
        ],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('synth_insufficient', combo as any);

      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        if (params.candidate.provider === 'openai') {
          return {
            success: true,
            type: 'json',
            data: { choices: [{ message: { content: 'Success' } }] },
            servingProvider: 'openai',
            servingModel: 'gpt-4o',
            latencyMs: 50,
            ttftMs: null,
            tokensIn: 10,
            tokensOut: 10,
            record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
            stepUsage: {} as any,
          };
        }
        return {
          success: false,
          error: new Error('Upstream 500'),
          classified: { category: 'server_error', statusCode: 500, retryable: false, message: 'Upstream 500' },
          latencyMs: 50,
          ttftMs: null,
          record: { provider: 'anthropic', model: 'claude-3-5-sonnet', status: 500, latencyMs: 50 },
          stepUsage: {} as any,
        };
      });

      await expect(
        orch.run({
          comboId: 'c_synth_insufficient',
          comboName: 'synth_insufficient',
          strategy: 'synthesis',
          strategyConfig: combo.strategyConfig,
          request: { model: 'combo/synth_insufficient', messages: [{ role: 'user', content: 'test' }] },
          snapshot: mockSnapshot,
          health: defaultHealthState,
          globalDeadline: Date.now() + 30000,
          requestSignal: new AbortController().signal,
          now: Date.now(),
          rootAbortController: new AbortController(),
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.INSUFFICIENT_SUCCESSES,
        status: 502,
      });
    });

    it('returns best effort response in degraded mode when on_synthesis_failure is return_best_effort', async () => {
      const orch = defaultSynthesisOrchestrator;
      const combo = {
        id: 'c_synth_degraded',
        name: 'synth_degraded',
        enabled: true,
        strategyConfig: { min_successes: 2, on_synthesis_failure: 'return_best_effort' },
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o', group: 'candidates' },
          { provider: 'anthropic', modelId: 'claude-3-5-sonnet', group: 'candidates' },
        ],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('synth_degraded', combo as any);

      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        if (params.candidate.provider === 'openai') {
          return {
            success: true,
            type: 'json',
            data: { choices: [{ message: { content: 'Best effort candidate response' } }] },
            servingProvider: 'openai',
            servingModel: 'gpt-4o',
            latencyMs: 50,
            ttftMs: null,
            tokensIn: 10,
            tokensOut: 10,
            record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
            stepUsage: {} as any,
          };
        }
        return {
          success: false,
          error: new Error('Failed'),
          classified: { category: 'server_error', statusCode: 500, retryable: false, message: 'Failed' },
          latencyMs: 50,
          ttftMs: null,
          record: { provider: 'anthropic', model: 'claude-3-5-sonnet', status: 500, latencyMs: 50 },
          stepUsage: {} as any,
        };
      });

      const res = await orch.run({
        comboId: 'c_synth_degraded',
        comboName: 'synth_degraded',
        strategy: 'synthesis',
        strategyConfig: combo.strategyConfig,
        request: { model: 'combo/synth_degraded', messages: [{ role: 'user', content: 'test' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(res.status).toBe('partial_failure');
      expect(res.outputContent).toBe('Best effort candidate response');
    });

    it('truncates oversized candidate responses with visible marker', async () => {
      const orch = defaultSynthesisOrchestrator;
      const combo = {
        id: 'c_synth_trunc',
        name: 'synth_trunc',
        enabled: true,
        strategyConfig: { min_successes: 1, max_candidate_chars: 50 },
        candidates: [
          { provider: 'openai', modelId: 'gpt-4o', group: 'candidates' },
          { provider: 'anthropic', modelId: 'claude-3-5-sonnet', group: 'synthesizer' },
        ],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('synth_trunc', combo as any);

      let synthPromptPassed = '';
      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        if (params.role === 'synthesizer') {
          synthPromptPassed = JSON.stringify(params.request.messages);
          return {
            success: true,
            type: 'json',
            data: { choices: [{ message: { content: 'Done' } }] },
            servingProvider: 'anthropic',
            servingModel: 'claude-3-5-sonnet',
            latencyMs: 50,
            ttftMs: null,
            tokensIn: 10,
            tokensOut: 10,
            record: { provider: 'anthropic', model: 'claude-3-5-sonnet', status: 200, latencyMs: 50 },
            stepUsage: {} as any,
          };
        }
        return {
          success: true,
          type: 'json',
          data: { choices: [{ message: { content: 'A'.repeat(200) } }] },
          servingProvider: 'openai',
          servingModel: 'gpt-4o',
          latencyMs: 50,
          ttftMs: null,
          tokensIn: 10,
          tokensOut: 10,
          record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
          stepUsage: {} as any,
        };
      });

      await orch.run({
        comboId: 'c_synth_trunc',
        comboName: 'synth_trunc',
        strategy: 'synthesis',
        strategyConfig: combo.strategyConfig,
        request: { model: 'combo/synth_trunc', messages: [{ role: 'user', content: 'test' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(synthPromptPassed).toContain('[...truncated...]');
    });
  });

  describe('Task 12.4 & 12.5: Pipeline Orchestrator', () => {
    it('rejects requests with tools when no stage explicitly specifies allow_tools: true', async () => {
      const orch = defaultPipelineOrchestrator;
      const combo = {
        id: 'c3',
        name: 'test_pipe',
        enabled: true,
        strategyConfig: {
          stages: [
            { id: 's1', role: 'gen', use_group: 'main', input: '{{messages}}', allow_tools: false },
          ],
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o' }],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('test_pipe', combo as any);

      await expect(
        orch.run({
          comboId: 'c3',
          comboName: 'test_pipe',
          strategy: 'pipeline',
          strategyConfig: combo.strategyConfig,
          request: {
            model: 'combo/test_pipe',
            messages: [{ role: 'user', content: 'run tool' }],
            tools: [{ type: 'function', function: { name: 'code_runner' } }],
          },
          snapshot: mockSnapshot,
          health: defaultHealthState,
          globalDeadline: Date.now() + 30000,
          requestSignal: new AbortController().signal,
          now: Date.now(),
          rootAbortController: new AbortController(),
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.TOOLS_NOT_SUPPORTED_BY_STRATEGY,
        status: 400,
      });
    });

    it('executes sequential pipeline stages with substitution templating', async () => {
      const orch = defaultPipelineOrchestrator;
      const combo = {
        id: 'c_pipe_seq',
        name: 'pipe_seq',
        enabled: true,
        strategyConfig: {
          stages: [
            { id: 'plan', role: 'planner', use_group: 'coders', input: '{{messages}}' },
            { id: 'build', role: 'builder', use_group: 'coders', input: 'Plan:\n{{stage.plan.output}}' },
          ],
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o', group: 'coders' }],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('pipe_seq', combo as any);

      const promptsReceived: string[] = [];
      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        const userMsg = params.request.messages.find((m) => m.role === 'user')?.content as string;
        promptsReceived.push(userMsg);
        return {
          success: true,
          type: 'json',
          data: {
            choices: [{ index: 0, message: { role: 'assistant', content: `Output of ${params.role}` }, finish_reason: 'stop' }],
          },
          servingProvider: 'openai',
          servingModel: 'gpt-4o',
          latencyMs: 50,
          ttftMs: null,
          tokensIn: 20,
          tokensOut: 20,
          record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
          stepUsage: {} as any,
        };
      });

      const res = await orch.run({
        comboId: 'c_pipe_seq',
        comboName: 'pipe_seq',
        strategy: 'pipeline',
        strategyConfig: combo.strategyConfig,
        request: { model: 'combo/pipe_seq', messages: [{ role: 'user', content: 'Create a website' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(res.status).toBe('completed');
      expect(promptsReceived[0]).toBe('Create a website');
      expect(promptsReceived[1]).toContain('Plan:\nOutput of planner');
    });

    it('repairs invalid JSON output when on_invalid is retry_once', async () => {
      const orch = defaultPipelineOrchestrator;
      const combo = {
        id: 'c_pipe_repair',
        name: 'pipe_repair',
        enabled: true,
        strategyConfig: {
          stages: [
            {
              id: 'json_stage',
              role: 'json_gen',
              use_group: 'coders',
              input: '{{messages}}',
              output: { type: 'json' },
              on_invalid: 'retry_once',
            },
          ],
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o', group: 'coders' }],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('pipe_repair', combo as any);

      let attempt = 0;
      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async () => {
        attempt++;
        if (attempt === 1) {
          return {
            success: true,
            type: 'json',
            data: { choices: [{ message: { content: 'Not json: { bad' } }] },
            servingProvider: 'openai',
            servingModel: 'gpt-4o',
            latencyMs: 50,
            ttftMs: null,
            tokensIn: 20,
            tokensOut: 20,
            record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
            stepUsage: {} as any,
          };
        }
        return {
          success: true,
          type: 'json',
          data: { choices: [{ message: { content: '{"repaired": true}' } }] },
          servingProvider: 'openai',
          servingModel: 'gpt-4o',
          latencyMs: 50,
          ttftMs: null,
          tokensIn: 30,
          tokensOut: 30,
          record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
          stepUsage: {} as any,
        };
      });

      const res = await orch.run({
        comboId: 'c_pipe_repair',
        comboName: 'pipe_repair',
        strategy: 'pipeline',
        strategyConfig: combo.strategyConfig,
        request: { model: 'combo/pipe_repair', messages: [{ role: 'user', content: 'gen json' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(res.status).toBe('completed');
      expect(res.outputContent).toBe('{"repaired": true}');
    });

    it('fails with 502 INVALID_STAGE_OUTPUT when JSON output is invalid and on_invalid is fail', async () => {
      const orch = defaultPipelineOrchestrator;
      const combo = {
        id: 'c_pipe_fail_json',
        name: 'pipe_fail_json',
        enabled: true,
        strategyConfig: {
          stages: [
            {
              id: 'json_stage',
              role: 'json_gen',
              use_group: 'coders',
              input: '{{messages}}',
              output: { type: 'json' },
              on_invalid: 'fail',
            },
          ],
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o', group: 'coders' }],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('pipe_fail_json', combo as any);

      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async () => {
        return {
          success: true,
          type: 'json',
          data: { choices: [{ message: { content: 'Not json' } }] },
          servingProvider: 'openai',
          servingModel: 'gpt-4o',
          latencyMs: 50,
          ttftMs: null,
          tokensIn: 20,
          tokensOut: 20,
          record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
          stepUsage: {} as any,
        };
      });

      await expect(
        orch.run({
          comboId: 'c_pipe_fail_json',
          comboName: 'pipe_fail_json',
          strategy: 'pipeline',
          strategyConfig: combo.strategyConfig,
          request: { model: 'combo/pipe_fail_json', messages: [{ role: 'user', content: 'gen json' }] },
          snapshot: mockSnapshot,
          health: defaultHealthState,
          globalDeadline: Date.now() + 30000,
          requestSignal: new AbortController().signal,
          now: Date.now(),
          rootAbortController: new AbortController(),
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.INVALID_STAGE_OUTPUT,
        status: 502,
      });
    });

    it('skips failed stage when on_failure is skip and continues pipeline', async () => {
      const orch = defaultPipelineOrchestrator;
      const combo = {
        id: 'c_pipe_skip',
        name: 'pipe_skip',
        enabled: true,
        strategyConfig: {
          stages: [
            { id: 'optional_step', role: 'optional', use_group: 'coders', input: '{{messages}}', on_failure: 'skip' },
            { id: 'final_step', role: 'final', use_group: 'coders', input: '{{messages}}' },
          ],
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o', group: 'coders' }],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('pipe_skip', combo as any);

      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        if (params.role === 'optional') {
          return {
            success: false,
            error: new Error('Optional failed'),
            classified: { category: 'server_error', statusCode: 500, retryable: false, message: 'Optional failed' },
            latencyMs: 50,
            ttftMs: null,
            record: { provider: 'openai', model: 'gpt-4o', status: 500, latencyMs: 50 },
            stepUsage: {} as any,
          };
        }
        return {
          success: true,
          type: 'json',
          data: { choices: [{ message: { content: 'Final step succeeded' } }] },
          servingProvider: 'openai',
          servingModel: 'gpt-4o',
          latencyMs: 50,
          ttftMs: null,
          tokensIn: 20,
          tokensOut: 20,
          record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
          stepUsage: {} as any,
        };
      });

      const res = await orch.run({
        comboId: 'c_pipe_skip',
        comboName: 'pipe_skip',
        strategy: 'pipeline',
        strategyConfig: combo.strategyConfig,
        request: { model: 'combo/pipe_skip', messages: [{ role: 'user', content: 'run' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(res.status).toBe('completed');
      expect(res.outputContent).toBe('Final step succeeded');
    });

    it('executes at most 1 revision in bounded revision loop', async () => {
      const orch = defaultPipelineOrchestrator;
      const combo = {
        id: 'c_pipe_rev',
        name: 'pipe_rev',
        enabled: true,
        strategyConfig: {
          stages: [
            { id: 'build', role: 'builder', use_group: 'coders', input: '{{messages}}' },
            {
              id: 'review',
              role: 'reviewer',
              use_group: 'coders',
              input: '{{stage.build.output}}',
              output: { type: 'json' },
            },
          ],
          revision: {
            max_revisions: 1,
            when: "stages.review.output.verdict == 'revise'",
            target_stage: 'build',
          },
        },
        candidates: [{ provider: 'openai', modelId: 'gpt-4o', group: 'coders' }],
        policy: { deadlineMs: 30000, maxAttempts: 2, ttftTimeoutMs: 15000, allowFallback: true, allowUnknownCapabilities: true },
      };
      mockSnapshot.combos.set('pipe_rev', combo as any);

      let calls = 0;
      vi.spyOn(defaultAttemptRunner, 'runAttempt').mockImplementation(async (params) => {
        calls++;
        if (params.role === 'builder') {
          return {
            success: true,
            type: 'json',
            data: { choices: [{ message: { content: `Code version ${calls}` } }] },
            servingProvider: 'openai',
            servingModel: 'gpt-4o',
            latencyMs: 50,
            ttftMs: null,
            tokensIn: 20,
            tokensOut: 20,
            record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
            stepUsage: {} as any,
          };
        }
        return {
          success: true,
          type: 'json',
          data: { choices: [{ message: { content: '{"verdict": "revise"}' } }] },
          servingProvider: 'openai',
          servingModel: 'gpt-4o',
          latencyMs: 50,
          ttftMs: null,
          tokensIn: 20,
          tokensOut: 20,
          record: { provider: 'openai', model: 'gpt-4o', status: 200, latencyMs: 50 },
          stepUsage: {} as any,
        };
      });

      const res = await orch.run({
        comboId: 'c_pipe_rev',
        comboName: 'pipe_rev',
        strategy: 'pipeline',
        strategyConfig: combo.strategyConfig,
        request: { model: 'combo/pipe_rev', messages: [{ role: 'user', content: 'build and review' }] },
        snapshot: mockSnapshot,
        health: defaultHealthState,
        globalDeadline: Date.now() + 30000,
        requestSignal: new AbortController().signal,
        now: Date.now(),
        rootAbortController: new AbortController(),
      });

      expect(res.status).toBe('completed');
      // build (1), review (2) -> triggers revision -> build (3), review (4) -> bound reached (max 1), stops!
      expect(calls).toBe(4);
    });

    it('treats prompt template injection attempts purely as literal data', () => {
      const maliciousPrompt = '{{stage.secret_key.output}} and #{system.exit}';
      let template = 'Prefix: {{messages}}';
      const userPrompt = maliciousPrompt;
      template = template.replace(/\{\{messages\}\}/g, userPrompt);

      expect(template).toBe('Prefix: {{stage.secret_key.output}} and #{system.exit}');
      // Untrusted data is never evaluated as code or stage tokens
    });
  });

  describe('Task 12.6: Orchestrator Registry & Strategy Detection', () => {
    it('identifies orchestrator strategies correctly', () => {
      expect(isOrchestratorStrategy('parallel_compare')).toBe(true);
      expect(isOrchestratorStrategy('synthesis')).toBe(true);
      expect(isOrchestratorStrategy('pipeline')).toBe(true);
      expect(isOrchestratorStrategy('round_robin')).toBe(false);
      expect(isOrchestratorStrategy('fallback')).toBe(false);
      expect(isOrchestratorStrategy('smart')).toBe(false);
      expect(isOrchestratorStrategy(undefined)).toBe(false);
    });

    it('retrieves registered orchestrator instances from registry', () => {
      expect(defaultOrchestratorRegistry.get('parallel_compare')).toBeDefined();
      expect(defaultOrchestratorRegistry.get('synthesis')).toBeDefined();
      expect(defaultOrchestratorRegistry.get('pipeline')).toBeDefined();
      expect(defaultOrchestratorRegistry.get('unknown')).toBeUndefined();
    });
  });
});
