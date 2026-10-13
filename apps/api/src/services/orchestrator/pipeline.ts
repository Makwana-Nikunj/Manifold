import { ErrorCode, MAX_PIPELINE_STAGES } from '@manifold/shared';
import type { ValidatedChatRequest } from '../../routes/v1/validation.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { defaultAttemptRunner, MIN_ATTEMPT_BUDGET_MS } from '../attempt-runner.js';
import { defaultConcurrencyLimiter } from '../concurrency-limiter.js';
import { calculateActualCost } from '../cost-calculator.js';
import type { RouteCandidate } from '../planner-types.js';
import { getPreset } from '../../providers/presets.js';
import type { ProviderPreset } from '../../providers/types.js';
import type { Orchestrator, OrchestratorRunResult, OrchestratorStepResult, RunContext } from './types.js';

export interface PipelineStageConfig {
  id: string;
  role: string;
  use_group: string;
  input: string; // "{{messages}}" or "{{stage.<id>.output}}"
  system?: string;
  output?: {
    type: 'text' | 'json';
    schema?: Record<string, unknown>;
  };
  max_tokens?: number;
  timeout_ms?: number;
  on_failure?: 'fail' | 'skip' | 'use_group';
  on_invalid?: 'retry_once' | 'fail';
  allow_tools?: boolean;
  require_distinct_provider_from?: string[];
}

export interface PipelineConfig {
  stages: PipelineStageConfig[];
  revision?: {
    max_revisions: number;
    when: string; // e.g. "stages.review.output.verdict == 'revise'"
    target_stage: string;
  };
  final?: string; // id of final stage, defaults to last stage
}

/**
 * Pipeline Orchestrator (§6.3, Task 12.4, Task 12.5).
 * Executes sequential stage contracts with substitution-only templating,
 * JSON validation with 1-shot repair, bounded revision loops, and distinct provider constraints.
 */
export class PipelineOrchestrator implements Orchestrator {
  readonly name = 'pipeline';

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

    const cfg = (ctx.strategyConfig ?? {}) as unknown as Partial<PipelineConfig>;
    const stages = (cfg.stages ?? []).slice(0, MAX_PIPELINE_STAGES);

    if (stages.length === 0) {
      throw new GatewayError({
        code: ErrorCode.ALL_CANDIDATES_FAILED,
        message: 'Pipeline combo has no stages defined',
        status: 502,
      });
    }

    // Tools policy check (§6.9)
    if (ctx.request.tools && ctx.request.tools.length > 0) {
      const anyStageAllowsTools = stages.some((s) => s.allow_tools);
      if (!anyStageAllowsTools) {
        throw new GatewayError({
          code: ErrorCode.TOOLS_NOT_SUPPORTED_BY_STRATEGY,
          message: "Tools are not supported by this pipeline as no stage specifies 'allow_tools: true'.",
          status: 400,
        });
      }
    }

    const stepResults: OrchestratorStepResult[] = [];
    const stageOutputs = new Map<string, string>();
    const stageProviders = new Map<string, string>();

    let stepCounter = 1;
    let revisionsUsed = 0;
    const maxRevisions = Math.min(cfg.revision?.max_revisions ?? 0, 1);

    // Resolve candidates by group
    const resolveCandidateForGroup = (
      groupName: string,
      disallowedProviders: string[] = [],
    ): RouteCandidate | undefined => {
      const candidatesInGroup = combo.candidates.filter(
        (c) => c.group === groupName && !disallowedProviders.includes(c.provider),
      );

      for (const row of candidatesInGroup) {
        const eligible = Array.from(ctx.snapshot.accounts.values())
          .filter((a) => a.enabled && a.provider === row.provider)
          .sort((a, b) => b.priority - a.priority);
        const acc = eligible[0];
        if (acc) {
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
        }
      }
      return undefined;
    };

    let currentStageIndex = 0;
    let lastServingCandidate: RouteCandidate | undefined;
    let lastFinalData: unknown = null;

    while (currentStageIndex < stages.length) {
      const stage = stages[currentStageIndex];
      if (!stage) break;
      const isFinalStage = currentStageIndex === stages.length - 1;

      // Check distinct provider constraints
      const disallowedProviders: string[] = [];
      if (stage.require_distinct_provider_from) {
        for (const depId of stage.require_distinct_provider_from) {
          const prevProvider = stageProviders.get(depId);
          if (prevProvider) disallowedProviders.push(prevProvider);
        }
      }

      const candidate = resolveCandidateForGroup(stage.use_group, disallowedProviders);
      if (!candidate) {
        if (stage.on_failure === 'skip') {
          currentStageIndex++;
          continue;
        }
        throw new GatewayError({
          code: ErrorCode.PIPELINE_STAGE_FAILED,
          message: `Stage '${stage.id}' could not resolve an eligible candidate in group '${stage.use_group}'.`,
          status: 502,
        });
      }

      lastServingCandidate = candidate;

      // Substitution-only templating (treated as data)
      let stageInput = stage.input;
      if (stageInput.includes('{{messages}}')) {
        const userPrompt = ctx.request.messages
          .filter((m) => m.role === 'user')
          .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
          .join('\n\n');
        stageInput = stageInput.replace(/\{\{messages\}\}/g, userPrompt);
      }

      // Replace {{stage.<id>.output}}
      for (const [prevId, prevOutput] of stageOutputs.entries()) {
        const token = `{{stage.${prevId}.output}}`;
        if (stageInput.includes(token)) {
          stageInput = stageInput.replace(new RegExp(token, 'g'), prevOutput);
        }
      }

      // Check deadline
      const remainingTime = ctx.globalDeadline - Date.now();
      if (remainingTime < MIN_ATTEMPT_BUDGET_MS) {
        throw new GatewayError({
          code: ErrorCode.DEADLINE_EXCEEDED,
          message: `Deadline exceeded before executing pipeline stage '${stage.id}'.`,
          status: 504,
        });
      }

      // Slot acquisition for current stage
      const releaseSlot = defaultConcurrencyLimiter.acquire();

      try {
        const stageMessages: ValidatedChatRequest['messages'] = [];
        if (stage.system) {
          stageMessages.push({ role: 'system' as const, content: stage.system });
        }
        stageMessages.push({ role: 'user' as const, content: stageInput });

        const stageReq = {
          ...ctx.request,
          messages: stageMessages,
          model: candidate.modelId,
          max_tokens: stage.max_tokens ?? ctx.request.max_tokens,
          stream: isFinalStage && (ctx.stream ?? false),
          tools: stage.allow_tools ? ctx.request.tools : undefined,
        };

        let outcome = await defaultAttemptRunner.runAttempt({
          candidate,
          request: stageReq,
          remainingTimeMs: Math.min(remainingTime, stage.timeout_ms ?? 45_000),
          ttftTimeoutMs: 15_000,
          requestSignal: ctx.requestSignal,
          stepIndex: stepCounter++,
          role: stage.role,
        });

        if (!outcome.success) {
          if (stage.on_failure === 'skip') {
            currentStageIndex++;
            continue;
          }
          throw new GatewayError({
            code: ErrorCode.PIPELINE_STAGE_FAILED,
            message: `Pipeline stage '${stage.id}' failed: ${outcome.record.error ?? 'Unknown error'}`,
            status: 502,
          });
        }

        const modelRecord = ctx.snapshot.models.get(`${candidate.provider}/${candidate.modelId}`);
        const cost = calculateActualCost(modelRecord, outcome.tokensIn, outcome.tokensOut);

        if (outcome.type === 'stream') {
          stepResults.push({
            stepIndex: stepCounter - 1,
            role: stage.role,
            provider: candidate.provider,
            modelId: candidate.modelId,
            accountId: candidate.account.id,
            status: 200,
            latencyMs: outcome.record.latencyMs,
            tokensIn: outcome.tokensIn,
            tokensOut: outcome.tokensOut,
            costAmount: cost.amount,
            costBasis: cost.basis,
          });

          return {
            status: 'completed',
            steps: stepResults,
            totalLatencyMs: Date.now() - startTime,
            servingProvider: candidate.provider,
            servingModel: candidate.modelId,
            streamOutcome: outcome,
          };
        }

        const outcomeData = outcome.data as { choices?: Array<{ message?: { content?: string } }> } | undefined;
        let outputText: string = outcomeData?.choices?.[0]?.message?.content ?? '';

        // Output format validation (JSON parsing and repair)
        if (stage.output?.type === 'json') {
          let isValidJson = false;
          try {
            // Extract from markdown codefence if present
            const cleanText = outputText.replace(/^```json\s*/, '').replace(/\s*```$/, '').trim();
            JSON.parse(cleanText);
            isValidJson = true;
            outputText = cleanText;
          } catch {
            isValidJson = false;
          }

          if (!isValidJson && stage.on_invalid === 'retry_once') {
            // Repair attempt
            const repairMessages: ValidatedChatRequest['messages'] = [
              ...stageMessages,
              { role: 'assistant' as const, content: outputText },
              {
                role: 'user' as const,
                content: 'Your previous response was not valid JSON. Please respond with valid, parseable JSON only.',
              },
            ];

            const repairOutcome = await defaultAttemptRunner.runAttempt({
              candidate,
              request: { ...stageReq, messages: repairMessages },
              remainingTimeMs: Math.min(ctx.globalDeadline - Date.now(), 20_000),
              ttftTimeoutMs: 10_000,
              requestSignal: ctx.requestSignal,
              stepIndex: stepCounter++,
              role: `${stage.role}_repair`,
            });

            if (repairOutcome.success && repairOutcome.type === 'json') {
              const repairData = repairOutcome.data as { choices?: Array<{ message?: { content?: string } }> } | undefined;
              const repairText: string = repairData?.choices?.[0]?.message?.content ?? '';
              try {
                const cleanRepair = repairText.replace(/^```json\s*/, '').replace(/\s*```$/, '').trim();
                JSON.parse(cleanRepair);
                outputText = cleanRepair;
                isValidJson = true;
                outcome = repairOutcome;
              } catch {
                isValidJson = false;
              }
            }
          }

          if (!isValidJson) {
            throw new GatewayError({
              code: ErrorCode.INVALID_STAGE_OUTPUT,
              message: `Stage '${stage.id}' failed JSON output validation.`,
              status: 502,
            });
          }
        }

        stageOutputs.set(stage.id, outputText);
        stageProviders.set(stage.id, candidate.provider);
        lastFinalData = outcome.data;

        stepResults.push({
          stepIndex: stepCounter - 1,
          role: stage.role,
          provider: candidate.provider,
          modelId: candidate.modelId,
          accountId: candidate.account.id,
          status: 200,
          latencyMs: outcome.record.latencyMs,
          tokensIn: outcome.tokensIn,
          tokensOut: outcome.tokensOut,
          costAmount: cost.amount,
          costBasis: cost.basis,
          content: outputText,
        });

        // Check revision loop condition
        if (
          cfg.revision &&
          revisionsUsed < maxRevisions &&
          currentStageIndex === stages.length - 1
        ) {
          let triggerRevision = false;
          if (cfg.revision.when.includes("verdict == 'revise'")) {
            triggerRevision = outputText.includes('"verdict": "revise"') || outputText.includes('"verdict":"revise"');
          }

          if (triggerRevision) {
            revisionsUsed++;
            const targetIdx = stages.findIndex((s) => s.id === cfg.revision?.target_stage);
            if (targetIdx !== -1) {
              currentStageIndex = targetIdx;
              continue;
            }
          }
        }

        currentStageIndex++;
      } finally {
        releaseSlot();
      }
    }

    const finalStageId = cfg.final ?? stages[stages.length - 1]?.id ?? '';
    const finalContent = stageOutputs.get(finalStageId) ?? '';

    return {
      status: 'completed',
      steps: stepResults,
      totalLatencyMs: Date.now() - startTime,
      servingProvider: lastServingCandidate?.provider ?? 'pipeline',
      servingModel: lastServingCandidate?.modelId ?? 'pipeline',
      outputContent: finalContent,
      finalData: lastFinalData ?? {
        id: `chatcmpl_${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(startTime / 1000),
        model: `combo/${ctx.comboName}`,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: finalContent },
            finish_reason: 'stop',
          },
        ],
      },
    };
  }
}

export const defaultPipelineOrchestrator = new PipelineOrchestrator();

/**
 * Task 12.5 Coding Review preset pipeline configuration.
 * Multi-stage pipeline: generator -> reviewer (distinct provider) with JSON verdict.
 */
export function createCodingReviewPipelineConfig(): PipelineConfig {
  return {
    stages: [
      {
        id: 'generate',
        role: 'generator',
        use_group: 'coders',
        input: '{{messages}}',
        output: { type: 'text' },
        max_tokens: 4000,
        timeout_ms: 45_000,
        on_failure: 'fail',
        allow_tools: false,
      },
      {
        id: 'review',
        role: 'reviewer',
        use_group: 'reviewers',
        require_distinct_provider_from: ['generate'],
        input: 'Review the following code for defects, correctness, and security vulnerabilities. Respond with a JSON object containing "verdict" ("approve" or "revise") and "issues" (an array of severity-tagged issues).\n\n{{stage.generate.output}}',
        output: {
          type: 'json',
          schema: {
            type: 'object',
            required: ['verdict', 'issues'],
            properties: {
              verdict: { type: 'string', enum: ['approve', 'revise'] },
              issues: { type: 'array', items: { type: 'object' } },
            },
          },
        },
        max_tokens: 1200,
        timeout_ms: 30_000,
        on_failure: 'fail',
        on_invalid: 'retry_once',
      },
    ],
    revision: {
      max_revisions: 1,
      when: "stages.review.output.verdict == 'revise'",
      target_stage: 'generate',
    },
    final: 'generate',
  };
}
