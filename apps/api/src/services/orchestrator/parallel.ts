import { ErrorCode, MAX_STRATEGY_FAN_OUT } from '@manifold/shared';
import { GatewayError } from '../../middleware/gateway-error.js';
import { defaultAttemptRunner, MIN_ATTEMPT_BUDGET_MS } from '../attempt-runner.js';
import { defaultConcurrencyLimiter } from '../concurrency-limiter.js';
import { calculateActualCost } from '../cost-calculator.js';
import type { RouteCandidate } from '../planner-types.js';
import { getPreset } from '../../providers/presets.js';
import type { ProviderPreset } from '../../providers/types.js';
import type { Orchestrator, OrchestratorRunResult, OrchestratorStepResult, RunContext } from './types.js';

export interface ParallelCompareConfig {
  wait?: 'all' | 'quorum';
  quorum?: number;
  timeout_ms?: number;
}

/**
 * Parallel Compare Orchestrator (§6.2, §6.3, Task 12.2).
 * Fans out across candidate models concurrently with all-or-nothing slot acquisition,
 * quorum completion with straggler cancellation, and structured per-participant results.
 */
export class ParallelCompareOrchestrator implements Orchestrator {
  readonly name = 'parallel_compare';

  async run(ctx: RunContext): Promise<OrchestratorRunResult> {
    const startTime = Date.now();
    const combo = ctx.snapshot.combos.get(ctx.comboName);
    if (!combo) {
      throw new GatewayError({
        code: ErrorCode.MODEL_NOT_FOUND,
        message: `Combo 'combo/${ctx.comboName}' not found`,
        status: 404,
      });
    }

    // Requests with tools are forbidden by parallel_compare (§6.9)
    if (ctx.request.tools && ctx.request.tools.length > 0) {
      throw new GatewayError({
        code: ErrorCode.TOOLS_NOT_SUPPORTED_BY_STRATEGY,
        message: "Tool calling ('tools') is not supported by the parallel_compare strategy.",
        status: 400,
      });
    }

    const cfg = (ctx.strategyConfig ?? {}) as ParallelCompareConfig;
    const waitMode = cfg.wait ?? 'all';
    const quorumCount = cfg.quorum ?? 2;

    // Filter eligible candidates
    const rawCandidates = combo.candidates.filter((c) => !c.group || c.group === 'main' || c.group === 'candidates');
    // Enforce fan-out hard cap
    const selectedRows = rawCandidates.slice(0, MAX_STRATEGY_FAN_OUT);

    if (selectedRows.length === 0) {
      throw new GatewayError({
        code: ErrorCode.ALL_CANDIDATES_FAILED,
        message: 'No candidates available in combo for parallel execution',
        status: 502,
      });
    }

    // Resolve candidates into executable RouteCandidates
    const executableCandidates: RouteCandidate[] = [];
    for (const row of selectedRows) {
      const firstAllowed = row.accountAllowlist?.[0];
      let targetAccount = firstAllowed
        ? ctx.snapshot.accounts.get(firstAllowed)
        : undefined;

      if (!targetAccount) {
        // Pick best enabled account by provider
        const eligible = Array.from(ctx.snapshot.accounts.values())
          .filter((a) => a.enabled && a.provider === row.provider)
          .sort((a, b) => b.priority - a.priority);
        targetAccount = eligible[0];
      }

      if (targetAccount) {
        let preset: ProviderPreset;
        try {
          preset = getPreset(row.provider);
        } catch {
          preset = {
            id: row.provider,
            displayName: row.provider.toUpperCase(),
            baseUrl: `https://api.${row.provider}.com`,
            authHeader: 'bearer',
            category: 'api_key',
            authType: 'api_key',
            credentialFields: [],
            endpoints: ['chat'],
            tags: [],
            notices: [],
            rateLimitScope: 'account',
            supports: { chat: true, stream: true },
            discovery: { modelsEndpoint: true },
            defaultModels: [],
            suggestedModels: [row.modelId],
          };
        }

        executableCandidates.push({
          provider: row.provider,
          modelId: row.modelId,
          group: row.group,
          weight: row.weight ?? 1,
          account: targetAccount,
          preset,
        });
      }
    }

    if (executableCandidates.length === 0) {
      throw new GatewayError({
        code: ErrorCode.ALL_CANDIDATES_FAILED,
        message: 'No active accounts available for any configured candidates',
        status: 502,
      });
    }

    // All-or-nothing slot group acquisition (§6.4)
    const releaseSlots = defaultConcurrencyLimiter.acquireGroup(executableCandidates.length);

    try {
      const stepResults: OrchestratorStepResult[] = [];
      let successCount = 0;
      const stragglerControllers: AbortController[] = [];

      // Create child abort controller linked to root signal
      const quorumAbortController = new AbortController();
      ctx.requestSignal.addEventListener('abort', () => {
        quorumAbortController.abort('Root request aborted');
      }, { once: true });

      const tasks = executableCandidates.map(async (cand, idx) => {
        const stepIndex = idx + 1;
        const childController = new AbortController();
        stragglerControllers.push(childController);

        quorumAbortController.signal.addEventListener('abort', () => {
          childController.abort('Quorum reached or request aborted');
        }, { once: true });

        const now = Date.now();
        const remainingTime = ctx.globalDeadline - now;
        if (remainingTime < MIN_ATTEMPT_BUDGET_MS) {
          stepResults.push({
            stepIndex,
            role: 'participant',
            provider: cand.provider,
            modelId: cand.modelId,
            accountId: cand.account.id,
            status: 504,
            latencyMs: 0,
            costAmount: null,
            costBasis: 'unknown',
            error: 'Deadline exceeded before starting candidate',
          });
          return;
        }

        const candidateReq = {
          ...ctx.request,
          model: cand.modelId,
          stream: false, // parallel participants always return full text
        };

        const outcome = await defaultAttemptRunner.runAttempt({
          candidate: cand,
          request: candidateReq,
          remainingTimeMs: remainingTime,
          ttftTimeoutMs: 15_000,
          requestSignal: childController.signal,
          stepIndex,
          role: 'participant',
        });

        if (outcome.success && outcome.type === 'json') {
          const modelRecord = ctx.snapshot.models.get(`${cand.provider}/${cand.modelId}`);
          const cost = calculateActualCost(modelRecord, outcome.tokensIn, outcome.tokensOut);
          successCount++;
          const outcomeData = outcome.data as { choices?: Array<{ message?: { content?: string }; finish_reason?: string }> } | undefined;
          const choice = outcomeData?.choices?.[0];
          const text: string = choice?.message?.content ?? '';
          const finishReason: string = choice?.finish_reason ?? 'stop';

          stepResults.push({
            stepIndex,
            role: 'participant',
            provider: cand.provider,
            modelId: cand.modelId,
            accountId: cand.account.id,
            status: 200,
            latencyMs: outcome.record.latencyMs,
            tokensIn: outcome.tokensIn,
            tokensOut: outcome.tokensOut,
            costAmount: cost.amount,
            costBasis: cost.basis,
            content: text,
            finishReason,
          });

          // Check quorum completion
          if (waitMode === 'quorum' && successCount >= quorumCount) {
            // Cancel remaining stragglers!
            for (const c of stragglerControllers) {
              if (c !== childController) {
                c.abort('Quorum reached');
              }
            }
          }
        } else {
          stepResults.push({
            stepIndex,
            role: 'participant',
            provider: cand.provider,
            modelId: cand.modelId,
            accountId: cand.account.id,
            status: outcome.record.status,
            latencyMs: outcome.record.latencyMs,
            costAmount: null,
            costBasis: 'unknown',
            error: outcome.record.error ?? 'Candidate call failed',
          });
        }
      });

      await Promise.allSettled(tasks);

      // Sort step results by stepIndex
      stepResults.sort((a, b) => a.stepIndex - b.stepIndex);

      const allSuccess = successCount === executableCandidates.length;
      const anySuccess = successCount > 0;
      const status: 'completed' | 'partial_failure' | 'failed' = allSuccess
        ? 'completed'
        : anySuccess
          ? 'partial_failure'
          : 'failed';

      const firstSuccess = stepResults.find((s) => s.status === 200);

      return {
        status,
        steps: stepResults,
        totalLatencyMs: Date.now() - startTime,
        servingProvider: firstSuccess?.provider ?? executableCandidates[0]?.provider ?? 'unknown',
        servingModel: firstSuccess?.modelId ?? executableCandidates[0]?.modelId ?? 'unknown',
        finalData: {
          id: `run_${Date.now()}`,
          object: 'gateway.combo.run',
          created: Math.floor(startTime / 1000),
          combo: `combo/${ctx.comboName}`,
          strategy: 'parallel_compare',
          status,
          results: stepResults.map((s) => ({
            step_index: s.stepIndex,
            provider: s.provider,
            model: s.modelId,
            status: s.status,
            latency_ms: s.latencyMs,
            tokens_in: s.tokensIn ?? null,
            tokens_out: s.tokensOut ?? null,
            cost_amount: s.costAmount,
            cost_basis: s.costBasis,
            content: s.content ?? null,
            finish_reason: s.finishReason ?? null,
            error: s.error ?? null,
          })),
        },
      };
    } finally {
      releaseSlots();
    }
  }
}

export const defaultParallelCompareOrchestrator = new ParallelCompareOrchestrator();
