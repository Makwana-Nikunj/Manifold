import { ErrorCode, MAX_STRATEGY_FAN_OUT } from '@manifold/shared';
import type { ValidatedChatRequest } from '../../routes/v1/validation.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { defaultAttemptRunner, MIN_ATTEMPT_BUDGET_MS } from '../attempt-runner.js';
import { defaultConcurrencyLimiter } from '../concurrency-limiter.js';
import { calculateActualCost } from '../cost-calculator.js';
import type { RouteCandidate } from '../planner-types.js';
import { getPreset } from '../../providers/presets.js';
import type { ProviderPreset } from '../../providers/types.js';
import type { Orchestrator, OrchestratorRunResult, OrchestratorStepResult, RunContext } from './types.js';

export interface SynthesisConfig {
  min_successes?: number;
  max_candidate_chars?: number;
  on_synthesis_failure?: 'fail' | 'return_best_effort';
  system_prompt?: string;
}

/**
 * Synthesis Orchestrator (§6.3, Task 12.3).
 * Runs candidate models concurrently, anonymizes and truncates responses,
 * and synthesizes the outputs with a designated synthesizer model.
 */
export class SynthesisOrchestrator implements Orchestrator {
  readonly name = 'synthesis';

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

    // Tools are forbidden by synthesis (§6.9)
    if (ctx.request.tools && ctx.request.tools.length > 0) {
      throw new GatewayError({
        code: ErrorCode.TOOLS_NOT_SUPPORTED_BY_STRATEGY,
        message: "Tool calling ('tools') is not supported by the synthesis strategy.",
        status: 400,
      });
    }

    const cfg = (ctx.strategyConfig ?? {}) as SynthesisConfig;
    const minSuccesses = cfg.min_successes ?? 2;
    const maxChars = cfg.max_candidate_chars ?? 12_000;
    const onFailure = cfg.on_synthesis_failure ?? 'fail';

    // Separate candidate models from synthesizer model
    const candidateRows = combo.candidates
      .filter((c) => !c.group || c.group === 'main' || c.group === 'candidates')
      .slice(0, MAX_STRATEGY_FAN_OUT);

    const synthesizerRows = combo.candidates.filter((c) => c.group === 'synthesizer');
    const synthRow = synthesizerRows[0] ?? candidateRows[0];

    if (candidateRows.length === 0 || !synthRow) {
      throw new GatewayError({
        code: ErrorCode.ALL_CANDIDATES_FAILED,
        message: 'Synthesis requires at least one candidate target and a synthesizer target',
        status: 502,
      });
    }

    // Helper to resolve executable candidate
    const resolveCandidate = (row: typeof candidateRows[0]): RouteCandidate | undefined => {
      const eligible = Array.from(ctx.snapshot.accounts.values())
        .filter((a) => a.enabled && a.provider === row.provider)
        .sort((a, b) => b.priority - a.priority);
      const acc = eligible[0];
      if (!acc) return undefined;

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

      return {
        provider: row.provider,
        modelId: row.modelId,
        group: row.group,
        weight: row.weight ?? 1,
        account: acc,
        preset,
      };
    };

    const executableCandidates: RouteCandidate[] = [];
    for (const r of candidateRows) {
      const c = resolveCandidate(r);
      if (c) executableCandidates.push(c);
    }

    const executableSynthesizer = resolveCandidate(synthRow);
    if (executableCandidates.length === 0 || !executableSynthesizer) {
      throw new GatewayError({
        code: ErrorCode.ALL_CANDIDATES_FAILED,
        message: 'No active accounts available for synthesis targets',
        status: 502,
      });
    }

    // All-or-nothing slot acquisition: participants + synthesizer (§6.4)
    const releaseSlots = defaultConcurrencyLimiter.acquireGroup(executableCandidates.length + 1);

    try {
      const stepResults: OrchestratorStepResult[] = [];
      const successfulTexts: Array<{ text: string; cand: RouteCandidate }> = [];

      // Phase 1: Fan-out participants
      const participantTasks = executableCandidates.map(async (cand, idx) => {
        const stepIndex = idx + 1;
        const remainingTime = ctx.globalDeadline - Date.now();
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
            error: 'Deadline exceeded before starting participant',
          });
          return;
        }

        const candidateReq = {
          ...ctx.request,
          model: cand.modelId,
          stream: false,
        };

        const outcome = await defaultAttemptRunner.runAttempt({
          candidate: cand,
          request: candidateReq,
          remainingTimeMs: remainingTime,
          ttftTimeoutMs: 15_000,
          requestSignal: ctx.requestSignal,
          stepIndex,
          role: 'participant',
        });

        if (outcome.success && outcome.type === 'json') {
          const modelRecord = ctx.snapshot.models.get(`${cand.provider}/${cand.modelId}`);
          const cost = calculateActualCost(modelRecord, outcome.tokensIn, outcome.tokensOut);
          const outcomeData = outcome.data as { choices?: Array<{ message?: { content?: string } }> } | undefined;
          const choice = outcomeData?.choices?.[0];
          let text: string = choice?.message?.content ?? '';
          if (text.length > maxChars) {
            text = text.slice(0, maxChars) + '\n[...truncated...]';
          }

          successfulTexts.push({ text, cand });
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
          });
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
            error: outcome.record.error ?? 'Participant call failed',
          });
        }
      });

      await Promise.allSettled(participantTasks);

      // Check min successes threshold
      if (successfulTexts.length < minSuccesses) {
        if (successfulTexts.length > 0 && onFailure === 'return_best_effort') {
          // Degraded best-effort fallback
          const best = successfulTexts[0];
          if (best) {
            return {
              status: 'partial_failure',
              steps: stepResults,
              totalLatencyMs: Date.now() - startTime,
              servingProvider: best.cand.provider,
              servingModel: best.cand.modelId,
              outputContent: best.text,
              finalData: {
                id: `chatcmpl_${Date.now()}`,
                object: 'chat.completion',
                created: Math.floor(startTime / 1000),
                model: `combo/${ctx.comboName}`,
                choices: [
                  {
                    index: 0,
                    message: { role: 'assistant', content: best.text },
                    finish_reason: 'stop',
                  },
                ],
                usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
              },
            };
          }
        }

        if (successfulTexts.length === 0) {
          throw new GatewayError({
            code: ErrorCode.ALL_CANDIDATES_FAILED,
            message: 'All candidate participant models failed during synthesis fan-out',
            status: 502,
          });
        }

        throw new GatewayError({
          code: ErrorCode.INSUFFICIENT_SUCCESSES,
          message: `Synthesis requires at least ${minSuccesses} successful candidate responses, but only ${successfulTexts.length} succeeded.`,
          status: 502,
        });
      }

      // Phase 2: Synthesizer Step
      // Anonymize and randomize order of candidate responses
      const shuffled = [...successfulTexts].sort(() => Math.random() - 0.5);
      const labels = ['Response A', 'Response B', 'Response C', 'Response D'];

      let anonymousResponsesText = '';
      shuffled.forEach((item, idx) => {
        const label = labels[idx] ?? `Response #${idx + 1}`;
        anonymousResponsesText += `### ${label}:\n${item.text}\n\n`;
      });

      const synthSystemPrompt =
        cfg.system_prompt ??
        'You are a synthesizer AI. You are provided with anonymous responses from independent AI models to the user prompt. Synthesize a comprehensive, high-quality response that combines their strongest points, resolves discrepancies, and eliminates redundancies.';

      const synthesizerMessages: ValidatedChatRequest['messages'] = [
        { role: 'system' as const, content: synthSystemPrompt },
        ...ctx.request.messages,
        {
          role: 'user' as const,
          content: `Below are independent candidate model responses to synthesize:\n\n${anonymousResponsesText}`,
        },
      ];

      const synthReq = {
        ...ctx.request,
        messages: synthesizerMessages,
        model: executableSynthesizer.modelId,
        stream: ctx.stream ?? false,
      };

      const remainingTime = ctx.globalDeadline - Date.now();
      const synthOutcome = await defaultAttemptRunner.runAttempt({
        candidate: executableSynthesizer,
        request: synthReq,
        remainingTimeMs: remainingTime,
        ttftTimeoutMs: 15_000,
        requestSignal: ctx.requestSignal,
        stepIndex: executableCandidates.length + 1,
        role: 'synthesizer',
      });

      if (!synthOutcome.success) {
        if (onFailure === 'return_best_effort' && successfulTexts[0]) {
          const fallbackBest = successfulTexts[0];
          return {
            status: 'partial_failure',
            steps: stepResults,
            totalLatencyMs: Date.now() - startTime,
            servingProvider: fallbackBest.cand.provider,
            servingModel: fallbackBest.cand.modelId,
            outputContent: fallbackBest.text,
            finalData: {
              id: `chatcmpl_${Date.now()}`,
              object: 'chat.completion',
              created: Math.floor(startTime / 1000),
              model: `combo/${ctx.comboName}`,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: fallbackBest.text },
                  finish_reason: 'stop',
                },
              ],
            },
          };
        }

        throw new GatewayError({
          code: ErrorCode.ALL_CANDIDATES_FAILED,
          message: `Synthesizer step failed: ${synthOutcome.record.error ?? 'Unknown error'}`,
          status: 502,
        });
      }

      const synthModelRecord = ctx.snapshot.models.get(
        `${executableSynthesizer.provider}/${executableSynthesizer.modelId}`,
      );
      const synthCost = calculateActualCost(
        synthModelRecord,
        synthOutcome.tokensIn,
        synthOutcome.tokensOut,
      );

      if (synthOutcome.type === 'stream') {
        stepResults.push({
          stepIndex: executableCandidates.length + 1,
          role: 'synthesizer',
          provider: executableSynthesizer.provider,
          modelId: executableSynthesizer.modelId,
          accountId: executableSynthesizer.account.id,
          status: 200,
          latencyMs: synthOutcome.record.latencyMs,
          tokensIn: synthOutcome.tokensIn,
          tokensOut: synthOutcome.tokensOut,
          costAmount: synthCost.amount,
          costBasis: synthCost.basis,
        });

        return {
          status: 'completed',
          steps: stepResults,
          totalLatencyMs: Date.now() - startTime,
          servingProvider: executableSynthesizer.provider,
          servingModel: executableSynthesizer.modelId,
          streamOutcome: synthOutcome,
        };
      }

      const synthData = synthOutcome.data as { choices?: Array<{ message?: { content?: string } }> } | undefined;
      const synthChoice = synthData?.choices?.[0];
      const finalContent: string = synthChoice?.message?.content ?? '';

      stepResults.push({
        stepIndex: executableCandidates.length + 1,
        role: 'synthesizer',
        provider: executableSynthesizer.provider,
        modelId: executableSynthesizer.modelId,
        accountId: executableSynthesizer.account.id,
        status: 200,
        latencyMs: synthOutcome.record.latencyMs,
        tokensIn: synthOutcome.tokensIn,
        tokensOut: synthOutcome.tokensOut,
        costAmount: synthCost.amount,
        costBasis: synthCost.basis,
        content: finalContent,
      });

      return {
        status: 'completed',
        steps: stepResults,
        totalLatencyMs: Date.now() - startTime,
        servingProvider: executableSynthesizer.provider,
        servingModel: executableSynthesizer.modelId,
        outputContent: finalContent,
        finalData: synthOutcome.data,
      };
    } finally {
      releaseSlots();
    }
  }
}

export const defaultSynthesisOrchestrator = new SynthesisOrchestrator();
