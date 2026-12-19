import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { KeyScope, ComboBudgetConfig } from '@manifold/shared';
import { ErrorCode, MAX_INFERENCE_BODY_SIZE } from '@manifold/shared';
import { getConfig } from '../../config/index.js';
import { authenticateGatewayKey } from '../../middleware/auth.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { logger } from '../../observability/index.js';
import { defaultAttemptRunner, MIN_ATTEMPT_BUDGET_MS } from '../../services/attempt-runner.js';
import { defaultConcurrencyLimiter } from '../../services/concurrency-limiter.js';
import { defaultKeyRateLimiter } from '../../services/rate-limiter.js';
import { defaultBudgetLedger } from '../../services/budget-ledger.js';
import { calculateActualCost, calculatePreFlightEstimate } from '../../services/cost-calculator.js';
import { estimateInputTokens } from '../../services/context-estimate.js';
import { lastKnownGoodOrderingStrategy } from '../../services/ordering/last-known-good.js';
import {
  defaultHealthState,
  isComboAllowedByKeyScope,
  isModelAllowedByKeyScope,
  resolveModelRoute,
} from '../../services/router.js';
import { defaultUsageBuffer } from '../../services/usage-buffer.js';
import { activeRequestTracker } from '../../services/active-requests.js';
import { defaultOrchestratorRegistry, isOrchestratorStrategy } from '../../services/orchestrator/registry.js';
import { getSnapshotManager } from '../../snapshot/index.js';
import { validateChatCompletionRequest, type ValidatedChatRequest } from './validation.js';
import {
  translateAnthropicToOpenAI,
  translateOpenAIToAnthropicResponse,
  AnthropicSseTransformer,
  formatAnthropicError,
} from './anthropic-adapter.js';

const UNSUPPORTED_ENDPOINTS = [
  '/v1/embeddings',
  '/v1/completions',
  '/v1/responses',
  '/v1/images/*',
  '/v1/audio/*',
  '/v1/fine_tuning/*',
  '/v1/files',
  '/v1/files/*',
  '/v1/assistants',
  '/v1/assistants/*',
  '/v1/threads',
  '/v1/threads/*',
];

export async function v1Routes(fastify: FastifyInstance) {
  // 1. Guard: Check unsupported endpoints and readiness
  fastify.addHook('onRequest', async (request, _reply) => {
    const isUnsupported = UNSUPPORTED_ENDPOINTS.some(
      (prefix) =>
        request.url === prefix ||
        (prefix.endsWith('/*') && request.url.startsWith(prefix.slice(0, -2))),
    );
    if (isUnsupported) return;

    const snapshot = getSnapshotManager()?.getSnapshot();
    if (!snapshot) {
      throw new GatewayError({
        code: ErrorCode.CONFIG_UNAVAILABLE,
        message: 'Gateway configuration is not yet available. Please retry shortly.',
        retryable: true,
        retryAfter: 5,
        status: 503,
      });
    }
  });

  // 2. Unsupported endpoints return explicit 404
  for (const path of UNSUPPORTED_ENDPOINTS) {
    fastify.all(path, async (request, _reply) => {
      throw new GatewayError({
        code: ErrorCode.UNSUPPORTED_ENDPOINT,
        message: `${request.method} ${request.url} is not supported by this gateway`,
        status: 404,
      });
    });
  }

  // 3. GET /v1/models — lists canonical model names visible to caller (§3.9, §4.10, §6.14)
  fastify.get(
    '/v1/models',
    { preHandler: authenticateGatewayKey },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const snapshot = getSnapshotManager()?.getSnapshot();
      if (!snapshot) {
        throw new GatewayError({
          code: ErrorCode.CONFIG_UNAVAILABLE,
          message: 'Gateway configuration is unavailable',
          status: 503,
        });
      }

      const keyScope = request.gatewayKey?.scope as KeyScope | null;
      const modelList: Array<{ id: string; object: string; created: number; owned_by: string }> =
        [];

      // Add combos only (bare virtual model names exposed by the gateway)
      for (const [comboName, combo] of snapshot.combos) {
        if (!combo.enabled) continue;
        if (!isComboAllowedByKeyScope(comboName, keyScope)) continue;
        const displayId = comboName.startsWith('combo/') ? comboName.slice(6) : comboName;

        modelList.push({
          id: displayId,
          object: 'model',
          created: Math.floor(combo.createdAt.getTime() / 1000),
          owned_by: 'manifold',
        });
      }

      return await reply.status(200).send({
        object: 'list',
        data: modelList,
      });
    },
  );

  // 4. GET /v1/models/:modelId — retrieve single model (§6.14)
  fastify.get(
    '/v1/models/*',
    { preHandler: authenticateGatewayKey },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const modelId = (request.params as { '*': string })['*'];
      const snapshot = getSnapshotManager()?.getSnapshot();
      if (!snapshot) {
        throw new GatewayError({
          code: ErrorCode.CONFIG_UNAVAILABLE,
          message: 'Gateway configuration is unavailable',
          status: 503,
        });
      }

      const keyScope = request.gatewayKey?.scope as KeyScope | null;

      const comboLookupName = modelId.startsWith('combo/') ? modelId.slice(6) : modelId;
      const matchedCombo = snapshot.combos.get(comboLookupName);

      if (matchedCombo && matchedCombo.enabled) {
        if (!isComboAllowedByKeyScope(comboLookupName, keyScope)) {
          throw new GatewayError({
            code: ErrorCode.FORBIDDEN_MODEL,
            message: `Gateway API key is not authorized to access combo '${modelId}'`,
            status: 403,
          });
        }

        return await reply.status(200).send({
          id: modelId,
          object: 'model',
          created: Math.floor(matchedCombo.createdAt.getTime() / 1000),
          owned_by: 'manifold',
        });
      }

      if (!modelId.startsWith('combo/')) {
        const model = snapshot.models.get(modelId);
        if (model && model.enabled) {
          if (!isModelAllowedByKeyScope(modelId, keyScope)) {
            throw new GatewayError({
              code: ErrorCode.FORBIDDEN_MODEL,
              message: `Gateway API key is not authorized to access model '${modelId}'`,
              status: 403,
            });
          }

          return await reply.status(200).send({
            id: modelId,
            object: 'model',
            created: Math.floor(model.createdAt.getTime() / 1000),
            owned_by: model.provider,
          });
        }
      }

      throw new GatewayError({
        code: ErrorCode.MODEL_NOT_FOUND,
        message: `Model '${modelId}' not found`,
        status: 404,
      });
    },
  );

  // 5. Shared inference request handler (OpenAI Chat Completions & Anthropic Messages)
  async function handleInferenceRequest(
    request: FastifyRequest,
    reply: FastifyReply,
    options: {
      validatedReq: ValidatedChatRequest;
      ignoredFields: string[];
      outputFormat: 'openai' | 'anthropic';
      originalModel?: string;
    },
  ) {
    const { validatedReq, ignoredFields, outputFormat, originalModel } = options;
    const isAnthropic = outputFormat === 'anthropic';
    const displayModel = originalModel ?? validatedReq.model;
    const releaseSlot = defaultConcurrencyLimiter.acquire();
    let slotReleased = false;
    const releaseSlotWrapper = () => {
      if (!slotReleased) {
        slotReleased = true;
        releaseSlot();
      }
    };
    const startTime = Date.now();
    let usageRecorded = false;

    try {
      const snapshot = getSnapshotManager()?.getSnapshot();
        if (!snapshot) {
          throw new GatewayError({
            code: ErrorCode.CONFIG_UNAVAILABLE,
            message: 'Gateway configuration is unavailable',
            status: 503,
          });
        }

        const noRetryHeader = request.headers['x-gateway-no-retry'] === '1';
        const taskHintHeader = request.headers['x-gateway-task'];
        const taskHint = typeof taskHintHeader === 'string' ? taskHintHeader : undefined;
        const keyScope = request.gatewayKey?.scope as KeyScope | null;

        // Plan routing candidates (§6.4, §6.7, Task 4.5)
        const routePlan = resolveModelRoute(
          validatedReq.model,
          snapshot,
          defaultHealthState,
          validatedReq,
          {
            now: startTime,
            noRetryHeader,
            keyScope,
            taskHint,
          },
        );
        const candidates = routePlan.candidates;
        const globalDeadline = startTime + routePlan.policy.deadlineMs;
        const ttftTimeout = routePlan.policy.ttftTimeoutMs;

        // Orchestrator & multi-result combo routing (§6.2, §6.7, Task 12.6)
        if (routePlan.type === 'combo') {
          const comboName = routePlan.canonicalName.replace(/^combo\//, '');
          if (routePlan.strategy === 'parallel_compare') {
            throw new GatewayError({
              code: ErrorCode.COMBO_REQUIRES_RUN_ENDPOINT,
              message: `Virtual model '${validatedReq.model}' uses multi-result strategy 'parallel_compare' which cannot be served via /v1/chat/completions. Use POST /gateway/v1/combos/${comboName}/run instead.`,
              status: 400,
            });
          }

          if (routePlan.strategy && isOrchestratorStrategy(routePlan.strategy)) {
            const strategyName = routePlan.strategy;
            const orchestrator = defaultOrchestratorRegistry.get(strategyName);
            if (orchestrator) {
              const comboRecord = snapshot.combos.get(comboName);
              const comboBudget = (comboRecord?.budget ?? null) as ComboBudgetConfig | null;

              // Check tools for synthesis
              if (strategyName === 'synthesis' && validatedReq.tools && validatedReq.tools.length > 0) {
                throw new GatewayError({
                  code: ErrorCode.TOOLS_NOT_SUPPORTED_BY_STRATEGY,
                  message: "Tool calling ('tools') is not supported by the synthesis strategy.",
                  status: 400,
                });
              }

              // Planned upstream units (worst-case calls)
              const plannedUnits = Math.min(candidates.length + 1, 8);
              if (getConfig().ENABLE_RATE_LIMITING && request.gatewayKey) {
                const rateCheck = defaultKeyRateLimiter.consume(request.gatewayKey.id, plannedUnits, startTime);
                if (!rateCheck.allowed) {
                  reply.header('Retry-After', rateCheck.resetInSeconds);
                  throw new GatewayError({
                    code: ErrorCode.RATE_LIMITED,
                    message: `API key rate limit exceeded. Planned ${plannedUnits} upstream units; remaining: ${rateCheck.remaining}.`,
                    status: 429,
                    retryable: true,
                    retryAfter: rateCheck.resetInSeconds,
                  });
                }
              }

              // Budget reservation
              let activeReservationId: string | null = null;
              if (comboRecord && comboBudget) {
                const estTokens = estimateInputTokens(validatedReq);
                const reservationsToReserve = candidates.map((cand) => {
                  const mRecord = snapshot.models.get(`${cand.provider}/${cand.modelId}`);
                  const estResult = calculatePreFlightEstimate(mRecord, estTokens, validatedReq.max_tokens);
                  return {
                    estimatedCost: estResult.amount,
                    estimatedTokens: estTokens + (validatedReq.max_tokens ?? 4096),
                    candidateKey: `${cand.provider}/${cand.modelId}`,
                  };
                });
                const reservationRes = defaultBudgetLedger.reserve(
                  comboRecord.id,
                  comboBudget,
                  reservationsToReserve.length > 0
                    ? reservationsToReserve
                    : [{ estimatedCost: null, estimatedTokens: estTokens + (validatedReq.max_tokens ?? 4096) }],
                  startTime,
                );
                if (!reservationRes.ok) {
                  if (reservationRes.retryAfter) {
                    reply.header('Retry-After', reservationRes.retryAfter);
                  }
                  throw new GatewayError({
                    code: reservationRes.code,
                    message: reservationRes.message,
                    status: reservationRes.status,
                    retryAfter: reservationRes.retryAfter,
                  });
                }
                activeReservationId = reservationRes.reservations[0]?.id ?? null;
              }

              // Release initial slot before running orchestrator
              releaseSlotWrapper();
              const rootAbortController = request.abortController ?? new AbortController();

              let orchResult;
              try {
                orchResult = await orchestrator.run({
                  comboId: comboRecord?.id ?? comboName,
                  comboName,
                  strategy: strategyName,
                  strategyConfig: comboRecord?.strategyConfig,
                  request: validatedReq,
                  snapshot,
                  health: defaultHealthState,
                  globalDeadline,
                  requestSignal: rootAbortController.signal,
                  now: startTime,
                  rootAbortController,
                  keyId: request.gatewayKey?.id,
                  stream: validatedReq.stream ?? false,
                });
              } catch (err) {
                if (activeReservationId) {
                  defaultBudgetLedger.release(activeReservationId);
                }
                throw err;
              }

              // Reconcile budget
              if (activeReservationId) {
                const actualCostSum = orchResult.steps.reduce(
                  (acc, s) => (s.costAmount != null ? acc + s.costAmount : acc),
                  0,
                );
                const actualTokensSum = orchResult.steps.reduce(
                  (acc, s) => acc + (s.tokensIn ?? 0) + (s.tokensOut ?? 0),
                  0,
                );
                defaultBudgetLedger.commit(activeReservationId, {
                  actualCost: actualCostSum > 0 ? actualCostSum : null,
                  actualTokens: actualTokensSum > 0 ? actualTokensSum : null,
                });
              }

              // Record usage
              usageRecorded = true;
              const eventId = crypto.randomUUID();
              defaultUsageBuffer.push(
                {
                  id: eventId,
                  ts: new Date(),
                  requestId: request.id,
                  keyId: request.gatewayKey?.id ?? null,
                  requested: routePlan.canonicalName,
                  selectedProvider: orchResult.servingProvider,
                  selectedModel: orchResult.servingModel,
                  accountId: null,
                  status: orchResult.status === 'failed' ? 502 : 200,
                  errorCategory: orchResult.status === 'failed' ? 'all_candidates_failed' : null,
                  latencyMs: orchResult.totalLatencyMs,
                  ttftMs: null,
                  tokensIn: orchResult.steps.reduce((acc, s) => acc + (s.tokensIn ?? 0), 0),
                  tokensOut: orchResult.steps.reduce((acc, s) => acc + (s.tokensOut ?? 0), 0),
                  attempts: orchResult.steps.map((s) => ({
                    provider: s.provider,
                    model: s.modelId,
                    accountId: s.accountId,
                    status: s.status,
                    latencyMs: s.latencyMs,
                    error: s.error,
                  })),
                  fallbackCount: 0,
                  comboId: comboRecord?.id ?? null,
                  strategy: routePlan.strategy,
                  upstreamCalls: orchResult.steps.length,
                  costAmount: orchResult.steps.reduce(
                    (acc, s) => (s.costAmount != null ? acc + s.costAmount : acc),
                    0,
                  ),
                  costCurrency: 'USD',
                  costBasis: orchResult.steps.every((s) => s.costBasis === 'actual') ? 'actual' : 'estimate',
                  costCharge: null,
                },
                orchResult.steps.map((s) => ({
                  id: crypto.randomUUID(),
                  eventId,
                  stepIndex: s.stepIndex,
                  role: s.role,
                  provider: s.provider,
                  modelId: s.modelId,
                  accountId: s.accountId,
                  status: s.status,
                  errorCategory: s.error ? 'upstream_error' : null,
                  latencyMs: s.latencyMs,
                  ttftMs: s.ttftMs ?? null,
                  tokensIn: s.tokensIn ?? null,
                  tokensOut: s.tokensOut ?? null,
                  costAmount: s.costAmount,
                  costBasis: s.costBasis,
                })),
              );

              // Streaming response from orchestrator (§6.7)
              if (orchResult.streamOutcome) {
                const streamOutcome = orchResult.streamOutcome;
                reply.raw.statusCode = 200;
                reply.raw.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
                reply.raw.setHeader('Cache-Control', 'no-cache, no-transform');
                reply.raw.setHeader('Connection', 'keep-alive');
                reply.raw.setHeader('X-Accel-Buffering', 'no');
                reply.raw.setHeader('x-request-id', request.id);
                reply.raw.setHeader('x-gateway-provider', orchResult.servingProvider);
                reply.raw.setHeader('x-gateway-model', orchResult.servingModel);
                reply.raw.setHeader('x-gateway-attempts', String(orchResult.steps.length));
                reply.raw.setHeader('x-gateway-combo', routePlan.canonicalName);
                reply.raw.setHeader('x-gateway-steps', String(orchResult.steps.length));
                if (orchResult.status === 'partial_failure') {
                  reply.raw.setHeader('x-gateway-degraded', 'synthesis_failed');
                }

                reply.header('x-request-id', request.id);
                reply.header('x-gateway-provider', orchResult.servingProvider);
                reply.header('x-gateway-model', orchResult.servingModel);
                reply.header('x-gateway-attempts', String(orchResult.steps.length));
                reply.header('x-gateway-combo', routePlan.canonicalName);
                reply.header('x-gateway-steps', String(orchResult.steps.length));

                if (isAnthropic) {
                  reply.raw.setHeader('anthropic-version', '2023-06-01');
                  reply.header('anthropic-version', '2023-06-01');
                }
                const anthropicTransformer = isAnthropic
                  ? new AnthropicSseTransformer(displayModel)
                  : null;

                const writeStreamChunk = (rawChunk: string | Uint8Array) => {
                  if (reply.raw.writableEnded) return;
                  const chunkStr =
                    typeof rawChunk === 'string'
                      ? rawChunk
                      : Buffer.from(rawChunk).toString('utf-8');
                  if (anthropicTransformer) {
                    const evts = anthropicTransformer.transform(chunkStr);
                    for (const e of evts) reply.raw.write(e);
                  } else {
                    reply.raw.write(rawChunk);
                  }
                };

                reply.raw.on('close', () => {
                  streamOutcome.attemptController.abort();
                });

                if (!streamOutcome.firstChunk.done && streamOutcome.firstChunk.value) {
                  writeStreamChunk(streamOutcome.firstChunk.value);
                }

                const heartbeatTimer = setInterval(() => {
                  if (!reply.raw.writableEnded) {
                    reply.raw.write(': heartbeat\n\n');
                  }
                }, 15_000);
                heartbeatTimer.unref();

                try {
                  while (!reply.raw.writableEnded) {
                    const nextItem = await streamOutcome.iterator.next();
                    if (nextItem.done) break;
                    writeStreamChunk(nextItem.value);
                  }
                } catch (streamErr) {
                  if (!reply.raw.writableEnded) {
                    if (isAnthropic) {
                      reply.raw.write(
                        `event: error\ndata: ${JSON.stringify({
                          type: 'error',
                          error: {
                            type: 'api_error',
                            message: (streamErr as Error).message || 'Upstream stream failed',
                          },
                        })}\n\n`,
                      );
                    } else {
                      reply.raw.write(
                        `data: ${JSON.stringify({
                          error: {
                            message: (streamErr as Error).message || 'Upstream stream failed',
                            type: 'upstream_error',
                            code: ErrorCode.UPSTREAM_STREAM_ERROR,
                          },
                        })}\n\n`,
                      );
                      reply.raw.write('data: [DONE]\n\n');
                    }
                  }
                } finally {
                  clearInterval(heartbeatTimer);
                  streamOutcome.cleanup();
                  if (anthropicTransformer && !reply.raw.writableEnded) {
                    const endEvts = anthropicTransformer.finish();
                    for (const e of endEvts) reply.raw.write(e);
                  }
                  if (!reply.raw.writableEnded) {
                    reply.raw.end();
                  }
                }

                return await reply;
              }

              // Non-streaming response
              reply.header('x-request-id', request.id);
              reply.header('x-gateway-provider', orchResult.servingProvider);
              reply.header('x-gateway-model', orchResult.servingModel);
              reply.header('x-gateway-attempts', String(orchResult.steps.length));
              reply.header('x-gateway-combo', routePlan.canonicalName);
              reply.header('x-gateway-steps', String(orchResult.steps.length));
              if (orchResult.status === 'partial_failure') {
                reply.header('x-gateway-degraded', 'synthesis_failed');
              }

              if (isAnthropic) {
                reply.header('anthropic-version', '2023-06-01');
                const anthropicPayload = translateOpenAIToAnthropicResponse(
                  orchResult.finalData as Record<string, unknown>,
                  displayModel,
                );
                return await reply.status(200).send(anthropicPayload);
              }

              return await reply.status(200).send(orchResult.finalData);
            }
          }
        }

        // Rate-limit units check per key (§6.5, Task 11.5)
        if (getConfig().ENABLE_RATE_LIMITING && request.gatewayKey) {
          const plannedUnits = candidates.length;
          const rateCheck = defaultKeyRateLimiter.consume(request.gatewayKey.id, plannedUnits, startTime);
          if (!rateCheck.allowed) {
            reply.header('Retry-After', rateCheck.resetInSeconds);
            throw new GatewayError({
              code: ErrorCode.RATE_LIMITED,
              message: `API key rate limit exceeded. Planned ${plannedUnits} upstream units; remaining: ${rateCheck.remaining}.`,
              status: 429,
              retryable: true,
              retryAfter: rateCheck.resetInSeconds,
            });
          }
        }

        // Budget reservation for combos (§6.5, §6.6, Task 11.4)
        let activeReservationId: string | null = null;
        const comboName = routePlan.type === 'combo' ? routePlan.canonicalName.replace(/^combo\//, '') : null;
        const comboRecord = comboName ? snapshot.combos.get(comboName) : null;
        const comboBudget = (comboRecord?.budget ?? null) as ComboBudgetConfig | null;

        if (comboRecord && comboBudget) {
          const estTokens = estimateInputTokens(validatedReq);
          const firstCandidate = candidates[0];
          let estCost: number | null = null;
          if (firstCandidate) {
            const mRecord = snapshot.models.get(`${firstCandidate.provider}/${firstCandidate.modelId}`);
            const estResult = calculatePreFlightEstimate(mRecord, estTokens, validatedReq.max_tokens);
            estCost = estResult.amount;
          }

          const reservationRes = defaultBudgetLedger.reserve(
            comboRecord.id,
            comboBudget,
            [
              {
                estimatedCost: estCost,
                estimatedTokens: estTokens + (validatedReq.max_tokens ?? 4096),
                candidateKey: firstCandidate ? `${firstCandidate.provider}/${firstCandidate.modelId}` : undefined,
              },
            ],
            startTime,
          );

          if (!reservationRes.ok) {
            if (reservationRes.retryAfter) {
              reply.header('Retry-After', reservationRes.retryAfter);
            }
            throw new GatewayError({
              code: reservationRes.code,
              message: reservationRes.message,
              status: reservationRes.status,
              retryAfter: reservationRes.retryAfter,
            });
          }

          activeReservationId = reservationRes.reservations[0]?.id ?? null;
        }

        const requestSignal = request.abortController?.signal ?? new AbortController().signal;

        let attemptCount = 0;
        let lastError: unknown = null;
        let lastErrorCategory = 'unknown';
        let totalJitterSleepMs = 0;
        const attempts: Array<{
          provider: string;
          model: string;
          accountId?: string;
          status: number;
          latencyMs: number;
          error?: string;
        }> = [];

        for (const candidate of candidates) {
          const now = Date.now();
          const remainingTime = globalDeadline - now;

          if (remainingTime < MIN_ATTEMPT_BUDGET_MS) {
            throw new GatewayError({
              code: ErrorCode.DEADLINE_EXCEEDED,
              message: 'Global deadline exceeded before completing request',
              status: 504,
            });
          }

          attemptCount++;
          const outcome = await defaultAttemptRunner.runAttempt({
            candidate,
            request: validatedReq,
            remainingTimeMs: remainingTime,
            ttftTimeoutMs: ttftTimeout,
            requestSignal,
            stepIndex: attemptCount,
            role: 'candidate',
          });

          attempts.push(outcome.record);

          if (outcome.success) {
            // Non-streaming response (§6.14)
            if (outcome.type === 'json') {
              const servingProvider = outcome.servingProvider;
              const servingModel = outcome.servingModel;

              activeRequestTracker.startRequest({
                id: request.id,
                provider: servingProvider,
                model: servingModel,
                tokensIn: outcome.tokensIn,
                ttftMs: outcome.latencyMs,
              });

              // Set standard gateway headers (§6.14)
              reply.header('x-request-id', request.id);
              reply.header('x-gateway-provider', servingProvider);
              reply.header('x-gateway-model', servingModel);
              reply.header('x-gateway-attempts', String(attemptCount));
              if (routePlan.type === 'combo') {
                reply.header('x-gateway-combo', routePlan.canonicalName);
                reply.header('x-gateway-steps', String(attemptCount));
                lastKnownGoodOrderingStrategy.recordSuccess(
                  routePlan.canonicalName.replace(/^combo\//, ''),
                  candidate,
                  Date.now(),
                );
              }
              if (ignoredFields.length > 0) {
                reply.header('x-gateway-ignored-fields', ignoredFields.join(', '));
              }

              // Structured request log line (§6.14 Task 3.10)
              logger.info(
                {
                  requestId: request.id,
                  keyId: request.gatewayKey?.id,
                  model: servingModel,
                  provider: servingProvider,
                  attempts: attemptCount,
                  latencyMs: Date.now() - startTime,
                  stream: false,
                },
                'Inference completion delivered successfully',
              );

              defaultHealthState.recordSuccess(candidate.account.id, candidate.modelId);

              // Calculate actual cost & commit reservation (§6.5, §6.6)
              const servingModelRecord = snapshot.models.get(`${servingProvider}/${servingModel}`);
              const actualCost = calculateActualCost(servingModelRecord, outcome.tokensIn, outcome.tokensOut);
              let finalCost = actualCost.amount;
              let finalBasis = actualCost.basis;

              if (activeReservationId) {
                const commitRes = defaultBudgetLedger.commit(activeReservationId, {
                  actualCost: actualCost.amount,
                  actualTokens: (outcome.tokensIn ?? 0) + (outcome.tokensOut ?? 0),
                });
                finalCost = commitRes.chargedCost;
                finalBasis = commitRes.costBasis;
                activeReservationId = null;
              }

              usageRecorded = true;
              defaultUsageBuffer.push({
                id: crypto.randomUUID(),
                ts: new Date(),
                requestId: request.id,
                keyId: request.gatewayKey?.id ?? null,
                requested: validatedReq.model,
                selectedProvider: servingProvider,
                selectedModel: servingModel,
                accountId: candidate.account.id,
                status: 200,
                errorCategory: null,
                latencyMs: Date.now() - startTime,
                ttftMs: null,
                tokensIn: outcome.tokensIn,
                tokensOut: outcome.tokensOut,
                attempts,
                fallbackCount: attemptCount - 1,
                comboId: routePlan.type === 'combo' ? routePlan.canonicalName : null,
                strategy: routePlan.strategy ?? null,
                upstreamCalls: attempts.length,
                costAmount: finalCost,
                costCurrency: 'USD',
                costBasis: finalBasis,
                costCharge: finalCost !== null ? finalCost.toString() : null,
              });

              activeRequestTracker.finishRequest(request.id, 'completed', { tokensOut: outcome.tokensOut });

              if (isAnthropic) {
                reply.header('anthropic-version', '2023-06-01');
                const anthropicPayload = translateOpenAIToAnthropicResponse(
                  outcome.data,
                  displayModel,
                );
                return await reply.status(200).send(anthropicPayload);
              }

              return await reply.status(200).send(outcome.data);
            }

            // Streaming response: TTFT already confirmed in AttemptRunner before commit!
            defaultHealthState.recordSuccess(candidate.account.id, candidate.modelId);

            const servingProvider = outcome.servingProvider;
            const servingModel = outcome.servingModel;
            const ttftMs = outcome.ttftMs;

            // Commit reservation for stream
            let streamCost: number | null = null;
            let streamBasis: 'actual' | 'estimate' | 'unknown' = 'unknown';

            if (activeReservationId) {
              const commitRes = defaultBudgetLedger.commit(activeReservationId, {
                actualCost: null,
                actualTokens: null,
              });
              streamCost = commitRes.chargedCost;
              streamBasis = commitRes.costBasis;
              activeReservationId = null;
            }

            // Structured request log line (§6.14 Task 3.10)
            logger.info(
              {
                requestId: request.id,
                keyId: request.gatewayKey?.id,
                model: servingModel,
                provider: servingProvider,
                attempts: attemptCount,
                latencyMs: Date.now() - startTime,
                stream: true,
              },
              'Inference completion stream committed successfully',
            );

            let streamedChars = 0;
            let parsedTokensIn: number | null = null;
            let parsedTokensOut: number | null = null;
            const estimatedPromptTokens = Math.max(1, estimateInputTokens(validatedReq));

            // Register active streaming request for live telemetry visualizer
            activeRequestTracker.startRequest({
              id: request.id,
              provider: servingProvider,
              model: servingModel,
              tokensIn: estimatedPromptTokens,
              ttftMs,
            });

            // Commit SSE response headers on raw Node response and Fastify reply
            reply.raw.statusCode = 200;
            reply.raw.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
            reply.raw.setHeader('Cache-Control', 'no-cache, no-transform');
            reply.raw.setHeader('Connection', 'keep-alive');
            reply.raw.setHeader('X-Accel-Buffering', 'no');
            reply.raw.setHeader('x-request-id', request.id);
            reply.raw.setHeader('x-gateway-provider', servingProvider);
            reply.raw.setHeader('x-gateway-model', servingModel);
            reply.raw.setHeader('x-gateway-attempts', String(attemptCount));
            if (routePlan.type === 'combo') {
              reply.raw.setHeader('x-gateway-combo', routePlan.canonicalName);
              reply.raw.setHeader('x-gateway-steps', String(attemptCount));
              lastKnownGoodOrderingStrategy.recordSuccess(
                routePlan.canonicalName.replace(/^combo\//, ''),
                candidate,
                Date.now(),
              );
            }
            if (ignoredFields.length > 0) {
              reply.raw.setHeader('x-gateway-ignored-fields', ignoredFields.join(', '));
            }

            reply.header('x-request-id', request.id);
            reply.header('x-gateway-provider', servingProvider);
            reply.header('x-gateway-model', servingModel);
            reply.header('x-gateway-attempts', String(attemptCount));
            if (routePlan.type === 'combo') {
              reply.header('x-gateway-combo', routePlan.canonicalName);
              reply.header('x-gateway-steps', String(attemptCount));
            }
            if (ignoredFields.length > 0) {
              reply.header('x-gateway-ignored-fields', ignoredFields.join(', '));
            }

            if (isAnthropic) {
              reply.raw.setHeader('anthropic-version', '2023-06-01');
              reply.header('anthropic-version', '2023-06-01');
            }
            const anthropicTransformer = isAnthropic
              ? new AnthropicSseTransformer(displayModel)
              : null;

            const writeStreamChunk = (rawChunk: string | Uint8Array) => {
              if (reply.raw.writableEnded) return;
              const chunkStr =
                typeof rawChunk === 'string'
                  ? rawChunk
                  : Buffer.from(rawChunk).toString('utf-8');
              streamedChars += chunkStr.length;
              const usageMatch = chunkStr.match(
                /"usage"\s*:\s*\{[^}]*"prompt_tokens"\s*:\s*(\d+)[^}]*"completion_tokens"\s*:\s*(\d+)/,
              );
              if (usageMatch) {
                parsedTokensIn = Number(usageMatch[1]);
                parsedTokensOut = Number(usageMatch[2]);
              }
              const currentTokensOut = parsedTokensOut ?? Math.max(1, Math.ceil(streamedChars / 4));
              activeRequestTracker.updateRequest(request.id, {
                tokensOut: currentTokensOut,
                ttftMs,
              });
              if (anthropicTransformer) {
                const evts = anthropicTransformer.transform(chunkStr);
                for (const e of evts) reply.raw.write(e);
              } else {
                reply.raw.write(rawChunk);
              }
            };

            // Abort upstream if client disconnects
            reply.raw.on('close', () => {
              outcome.attemptController.abort();
            });

            // Write first chunk if available
            if (!outcome.firstChunk.done && outcome.firstChunk.value) {
              writeStreamChunk(outcome.firstChunk.value);
            }

            // Send heartbeat comment every 15s during stream gaps (§6.6)
            const heartbeatTimer = setInterval(() => {
              if (!reply.raw.writableEnded) {
                reply.raw.write(': heartbeat\n\n');
              }
            }, 15_000);
            heartbeatTimer.unref();

            try {
              while (!reply.raw.writableEnded) {
                const nextItem = await outcome.iterator.next();
                if (nextItem.done) break;
                writeStreamChunk(nextItem.value);
              }
            } catch (streamErr) {
              activeRequestTracker.finishRequest(request.id, 'error');
              // After commit, stream error is emitted as SSE error event followed by [DONE] (§6.6)
              if (!reply.raw.writableEnded) {
                if (isAnthropic) {
                  reply.raw.write(
                    `event: error\ndata: ${JSON.stringify({
                      type: 'error',
                      error: {
                        type: 'api_error',
                        message: (streamErr as Error).message || 'Upstream stream failed',
                      },
                    })}\n\n`,
                  );
                } else {
                  reply.raw.write(
                    `data: ${JSON.stringify({
                      error: {
                        message: (streamErr as Error).message || 'Upstream stream failed',
                        type: 'upstream_error',
                        code: ErrorCode.UPSTREAM_STREAM_ERROR,
                      },
                    })}\n\n`,
                  );
                  reply.raw.write('data: [DONE]\n\n');
                }
              }
            } finally {
              clearInterval(heartbeatTimer);
              outcome.cleanup();
              if (anthropicTransformer && !reply.raw.writableEnded) {
                const endEvts = anthropicTransformer.finish();
                for (const e of endEvts) reply.raw.write(e);
              }
              if (!reply.raw.writableEnded) {
                reply.raw.end();
              }

              if (!usageRecorded) {
                usageRecorded = true;
                const finalTokensIn = parsedTokensIn ?? estimatedPromptTokens;
                const finalTokensOut = parsedTokensOut ?? Math.max(1, Math.ceil(streamedChars / 4));
                const servingModelRecord = snapshot.models.get(`${servingProvider}/${servingModel}`);
                const calculated = calculateActualCost(servingModelRecord, finalTokensIn, finalTokensOut);
                const finalStreamCost = streamCost ?? calculated.amount;
                const finalBasis = streamCost !== null ? streamBasis : calculated.basis;

                defaultUsageBuffer.push({
                  id: crypto.randomUUID(),
                  ts: new Date(),
                  requestId: request.id,
                  keyId: request.gatewayKey?.id ?? null,
                  requested: validatedReq.model,
                  selectedProvider: servingProvider,
                  selectedModel: servingModel,
                  accountId: candidate.account.id,
                  status: 200,
                  errorCategory: null,
                  latencyMs: Date.now() - startTime,
                  ttftMs,
                  tokensIn: finalTokensIn,
                  tokensOut: finalTokensOut,
                  attempts,
                  fallbackCount: attemptCount - 1,
                  comboId: routePlan.type === 'combo' ? routePlan.canonicalName : null,
                  strategy: routePlan.strategy ?? null,
                  upstreamCalls: attempts.length,
                  costAmount: finalStreamCost,
                  costCurrency: 'USD',
                  costBasis: finalBasis,
                  costCharge: finalStreamCost !== null ? finalStreamCost.toString() : null,
                });
                activeRequestTracker.finishRequest(request.id, 'completed', { tokensOut: finalTokensOut });
              }
            }

            return await reply;
          }

          // Candidate attempt failed before commit
          const classified = outcome.classified;
          lastError = outcome.error;
          lastErrorCategory = classified.category;

          // Record cooldown / failure in HealthState (§6.7, §6.13, §9.4)
          if (classified.category === 'rate_limited') {
            if (getConfig().ENABLE_RATE_LIMITING) {
              const isModelScoped = candidate.preset.rateLimitScope === 'account_model';
              defaultHealthState.recordRateLimit(
                candidate.account.id,
                classified.retryAfterSeconds,
                Date.now(),
                isModelScoped ? candidate.modelId : undefined,
              );
            }
          } else {
            defaultHealthState.recordFailure(candidate.account.id, classified.category);
          }

          // Non-retryable errors (e.g. client error) fail immediately without fallback,
          // unless this request is a combo with remaining fallback candidates available (§6.7)
          if (!classified.retryable) {
            const hasMoreCandidates =
              routePlan.type === 'combo' &&
              routePlan.policy.allowFallback &&
              attemptCount < candidates.length;

            if (!hasMoreCandidates) {
              throw new GatewayError({
                code:
                  classified.category === 'auth_failed'
                    ? ErrorCode.ALL_CANDIDATES_FAILED
                    : ErrorCode.INVALID_REQUEST,
                message: classified.message,
                status: classified.statusCode ?? 400,
              });
            }
          }

          // In-request retry jitter (§6.7): up to 250ms, cumulative capped at 500ms
          if (classified.category === 'rate_limited' && totalJitterSleepMs < 500) {
            const remainingBeforeJitter = globalDeadline - Date.now();
            const maxJitter = Math.min(
              250,
              500 - totalJitterSleepMs,
              Math.max(0, remainingBeforeJitter - MIN_ATTEMPT_BUDGET_MS),
            );
            if (maxJitter > 0) {
              const sleepMs = Math.floor(Math.random() * maxJitter);
              totalJitterSleepMs += sleepMs;
              await new Promise((r) => {
                setTimeout(r, sleepMs);
              });
            }
          }

          // Log fallback attempt
          logger.warn(
            {
              requestId: request.id,
              candidate: `${candidate.provider}/${candidate.modelId}`,
              attempt: attemptCount,
              category: classified.category,
              reason: classified.message,
            },
            'Provider candidate failed before commit, falling back to next candidate',
          );
        }

        // All candidates failed before commit (§6.7)
        if (activeReservationId) {
          defaultBudgetLedger.release(activeReservationId);
          activeReservationId = null;
        }

        usageRecorded = true;
        defaultUsageBuffer.push({
          id: crypto.randomUUID(),
          ts: new Date(),
          requestId: request.id,
          keyId: request.gatewayKey?.id ?? null,
          requested: validatedReq.model,
          selectedProvider: candidates[0]?.provider ?? 'unknown',
          selectedModel: candidates[0]?.modelId ?? validatedReq.model,
          accountId: candidates[0]?.account.id ?? null,
          status: lastErrorCategory === 'rate_limited' ? 429 : 502,
          errorCategory: lastErrorCategory,
          latencyMs: Date.now() - startTime,
          ttftMs: null,
          tokensIn: Math.max(1, estimateInputTokens(validatedReq)),
          tokensOut: 0,
          attempts,
          fallbackCount: attemptCount > 0 ? attemptCount - 1 : 0,
          comboId: routePlan.type === 'combo' ? routePlan.canonicalName : null,
          strategy: routePlan.strategy ?? null,
          upstreamCalls: attempts.length,
          costAmount: null,
          costCurrency: 'USD',
          costBasis: 'unknown',
          costCharge: null,
        });

        if (lastErrorCategory === 'rate_limited') {
          const retryAfterSec = defaultHealthState.getSoonestCooldownExpirySeconds(
            candidates.map((c) => c.account.id),
          );
          throw new GatewayError({
            code: ErrorCode.ALL_CANDIDATES_RATE_LIMITED,
            message: 'All eligible provider accounts are currently rate limited',
            status: 429,
            retryable: true,
            retryAfter: retryAfterSec,
          });
        }

        const lastErrorMessage = lastError instanceof Error ? lastError.message : String(lastError);
        throw new GatewayError({
          code: ErrorCode.ALL_CANDIDATES_FAILED,
          message: `All provider candidates failed. Last error: ${lastErrorMessage}`,
          status: 502,
        });
      } catch (err: unknown) {
        if (!usageRecorded) {
          usageRecorded = true;
          const status = err instanceof GatewayError ? err.status : 500;
          const errorCategory = err instanceof GatewayError ? err.code : 'unknown';
          const errMsg = err instanceof Error ? err.message : String(err);
          const rawBody =
            request.body && typeof request.body === 'object'
              ? (request.body as Record<string, unknown>)
              : {};
          const requestedModel =
            typeof rawBody['model'] === 'string' ? rawBody['model'] : 'unknown';
          const isCombo = requestedModel.startsWith('combo/');

          defaultUsageBuffer.push({
            id: crypto.randomUUID(),
            ts: new Date(),
            requestId: request.id,
            keyId: request.gatewayKey?.id ?? null,
            requested: requestedModel,
            selectedProvider: 'gateway',
            selectedModel: requestedModel,
            accountId: null,
            status,
            errorCategory,
            latencyMs: Date.now() - startTime,
            ttftMs: null,
            tokensIn: Math.max(1, estimateInputTokens(rawBody)),
            tokensOut: 0,
            attempts: [
              {
                provider: 'gateway',
                model: requestedModel,
                status,
                latencyMs: Date.now() - startTime,
                error: errMsg,
              },
            ],
            fallbackCount: 0,
            comboId: isCombo ? requestedModel : null,
            strategy: null,
            upstreamCalls: 0,
            costAmount: null,
            costCurrency: 'USD',
            costBasis: 'unknown',
            costCharge: null,
          });
        }
        if (isAnthropic) {
          const formatted = formatAnthropicError(err);
          reply.header('anthropic-version', '2023-06-01');
          return await reply.status(formatted.statusCode).send(formatted.payload);
        }
        throw err;
      } finally {
        releaseSlotWrapper();
      }
    }

  // 5. POST /v1/chat/completions — streaming and non-streaming completions (§3.6, §3.7)
  fastify.post(
    '/v1/chat/completions',
    {
      bodyLimit: MAX_INFERENCE_BODY_SIZE,
      preHandler: authenticateGatewayKey,
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { request: validatedReq, ignoredFields } = validateChatCompletionRequest(
        request.body,
      );
      return await handleInferenceRequest(request, reply, {
        validatedReq,
        ignoredFields,
        outputFormat: 'openai',
      });
    },
  );

  // 6. POST /v1/messages — Anthropic-compatible Messages API for Claude Code & Anthropic SDKs
  // Also register /v1/v1/messages and /messages aliases so both ANTHROPIC_BASE_URL with or without /v1 work seamlessly
  const anthropicMessagesHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const { request: validatedReq, originalModel } = translateAnthropicToOpenAI(
      request.body,
    );
    return await handleInferenceRequest(request, reply, {
      validatedReq,
      ignoredFields: [],
      outputFormat: 'anthropic',
      originalModel,
    });
  };

  for (const path of ['/v1/messages', '/v1/v1/messages', '/messages']) {
    fastify.post(
      path,
      {
        bodyLimit: MAX_INFERENCE_BODY_SIZE,
        preHandler: authenticateGatewayKey,
      },
      anthropicMessagesHandler,
    );
  }

  await Promise.resolve();
}
