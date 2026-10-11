import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { KeyScope } from '@manifold/shared';
import { ErrorCode } from '@manifold/shared';
import { authenticateGatewayKey } from '../../middleware/auth.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { logger } from '../../observability/index.js';
import { OpenAICompatAdapter } from '../../providers/openai-compat-adapter.js';
import { defaultConcurrencyLimiter } from '../../services/concurrency-limiter.js';
import {
  defaultHealthState,
  isComboAllowedByKeyScope,
  isModelAllowedByKeyScope,
  resolveModelRoute,
} from '../../services/router.js';
import { defaultUsageBuffer } from '../../services/usage-buffer.js';
import { getSnapshotManager } from '../../snapshot/index.js';
import { validateChatCompletionRequest } from './validation.js';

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

const MIN_ATTEMPT_BUDGET_MS = 2_000;
const CONNECT_TIMEOUT_MS = 10_000;

const defaultAdapter = new OpenAICompatAdapter();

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

      // Add combos
      for (const [comboName, combo] of snapshot.combos) {
        if (!combo.enabled) continue;
        const canonicalId = `combo/${comboName}`;
        if (!isComboAllowedByKeyScope(comboName, keyScope)) continue;

        modelList.push({
          id: canonicalId,
          object: 'model',
          created: Math.floor(combo.createdAt.getTime() / 1000),
          owned_by: 'manifold',
        });
      }

      // Add canonical provider/model pairs
      for (const [canonicalId, model] of snapshot.models) {
        if (!model.enabled) continue;
        if (!isModelAllowedByKeyScope(canonicalId, keyScope)) continue;

        modelList.push({
          id: canonicalId,
          object: 'model',
          created: Math.floor(model.createdAt.getTime() / 1000),
          owned_by: model.provider,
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

      if (modelId.startsWith('combo/')) {
        const comboName = modelId.slice(6);
        const combo = snapshot.combos.get(comboName);
        if (combo && combo.enabled) {
          if (!isComboAllowedByKeyScope(comboName, keyScope)) {
            throw new GatewayError({
              code: ErrorCode.FORBIDDEN_MODEL,
              message: `Gateway API key is not authorized to access combo '${modelId}'`,
              status: 403,
            });
          }

          return await reply.status(200).send({
            id: modelId,
            object: 'model',
            created: Math.floor(combo.createdAt.getTime() / 1000),
            owned_by: 'manifold',
          });
        }
      } else {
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

  // 5. POST /v1/chat/completions — streaming and non-streaming completions (§3.6, §3.7)
  fastify.post(
    '/v1/chat/completions',
    { preHandler: authenticateGatewayKey },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const releaseSlot = defaultConcurrencyLimiter.acquire();
      const startTime = Date.now();

      try {
        // Validate request against contract (§6.14)
        const { request: validatedReq, ignoredFields } = validateChatCompletionRequest(
          request.body,
        );

        const snapshot = getSnapshotManager()?.getSnapshot();
        if (!snapshot) {
          throw new GatewayError({
            code: ErrorCode.CONFIG_UNAVAILABLE,
            message: 'Gateway configuration is unavailable',
            status: 503,
          });
        }

        const noRetryHeader = request.headers['x-gateway-no-retry'] === '1';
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
          },
        );
        const candidates = routePlan.candidates;
        const globalDeadline = startTime + routePlan.policy.deadlineMs;
        const ttftTimeout = routePlan.policy.ttftTimeoutMs;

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
          const attemptStartTime = Date.now();
          const maxAttemptTime = validatedReq.stream ? ttftTimeout : 45_000;
          const attemptTimeout = Math.min(CONNECT_TIMEOUT_MS, maxAttemptTime, remainingTime);
          const attemptController = new AbortController();

          // Link request abort and timeout
          const timeoutId = setTimeout(() => {
            attemptController.abort(new Error('Attempt timeout'));
          }, attemptTimeout);
          timeoutId.unref();

          const onAbort = () => {
            attemptController.abort(requestSignal.reason);
          };
          requestSignal.addEventListener('abort', onAbort, { once: true });

          try {
            const result = await defaultAdapter.chat(validatedReq, candidate.preset, {
              accountId: candidate.account.id,
              apiKey: candidate.account.credentials,
              baseUrl: candidate.preset.baseUrl,
              signal: attemptController.signal,
              attemptTimeoutMs: attemptTimeout,
              stream: Boolean(validatedReq.stream),
              clientRequestedUsage: Boolean(validatedReq.stream_options?.include_usage),
              modelId: candidate.modelId,
            });

            // Non-streaming response (§6.14)
            if (result.type === 'json') {
              clearTimeout(timeoutId);
              requestSignal.removeEventListener('abort', onAbort);

              const servingProvider = result.servingProvider;
              const servingModel = result.servingModel;
              const attemptLatencyMs = Date.now() - attemptStartTime;

              attempts.push({
                provider: candidate.provider,
                model: candidate.modelId,
                accountId: candidate.account.id,
                status: 200,
                latencyMs: attemptLatencyMs,
              });

              // Set standard gateway headers (§6.14)
              reply.header('x-request-id', request.id);
              reply.header('x-gateway-provider', servingProvider);
              reply.header('x-gateway-model', servingModel);
              reply.header('x-gateway-attempts', String(attemptCount));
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

              defaultHealthState.recordSuccess(candidate.account.id);

              const rawUsage = result.data['usage'] as
                { prompt_tokens?: number; completion_tokens?: number } | undefined;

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
                tokensIn: rawUsage?.prompt_tokens ?? null,
                tokensOut: rawUsage?.completion_tokens ?? null,
                attempts,
                fallbackCount: attemptCount - 1,
              });

              return await reply.status(200).send(result.data);
            }

            // Streaming response: obtain iterator and await first chunk BEFORE committing headers!
            // If preamble overflow, unparseable SSE, or connect error occurs, iterator.next() throws,
            // which is caught by the candidate fallback attempt loop before sending 200 to client.
            const iterator = result.bodyStream[Symbol.asyncIterator]();
            const firstChunk = await iterator.next();

            // Stream commit point reached!
            clearTimeout(timeoutId);
            defaultHealthState.recordSuccess(candidate.account.id);

            const servingProvider = result.servingProvider;
            const servingModel = result.servingModel;
            const ttftMs = Date.now() - startTime;

            attempts.push({
              provider: candidate.provider,
              model: candidate.modelId,
              accountId: candidate.account.id,
              status: 200,
              latencyMs: Date.now() - attemptStartTime,
            });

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
              tokensIn: null,
              tokensOut: null,
              attempts,
              fallbackCount: attemptCount - 1,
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
            if (ignoredFields.length > 0) {
              reply.raw.setHeader('x-gateway-ignored-fields', ignoredFields.join(', '));
            }

            reply.header('x-request-id', request.id);
            reply.header('x-gateway-provider', servingProvider);
            reply.header('x-gateway-model', servingModel);
            reply.header('x-gateway-attempts', String(attemptCount));
            if (ignoredFields.length > 0) {
              reply.header('x-gateway-ignored-fields', ignoredFields.join(', '));
            }

            // Abort upstream if client disconnects
            reply.raw.on('close', () => {
              attemptController.abort();
            });

            // Write first chunk if available
            if (!firstChunk.done && firstChunk.value) {
              reply.raw.write(firstChunk.value);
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
                const nextItem = await iterator.next();
                if (nextItem.done) break;
                reply.raw.write(nextItem.value);
              }
            } catch (streamErr) {
              // After commit, stream error is emitted as SSE error event followed by [DONE] (§6.6)
              if (!reply.raw.writableEnded) {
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
            } finally {
              clearInterval(heartbeatTimer);
              requestSignal.removeEventListener('abort', onAbort);
              if (!reply.raw.writableEnded) {
                reply.raw.end();
              }
            }

            return await reply;
          } catch (err) {
            clearTimeout(timeoutId);
            requestSignal.removeEventListener('abort', onAbort);

            const classified = defaultAdapter.classifyError(err);
            lastError = err;
            lastErrorCategory = classified.category;
            const attemptLatencyMs = Date.now() - attemptStartTime;

            attempts.push({
              provider: candidate.provider,
              model: candidate.modelId,
              accountId: candidate.account.id,
              status: classified.statusCode ?? 500,
              latencyMs: attemptLatencyMs,
              error: classified.message,
            });

            // Record cooldown / failure in HealthState (§6.7)
            if (classified.category === 'rate_limited') {
              defaultHealthState.recordRateLimit(
                candidate.account.id,
                classified.retryAfterSeconds,
              );
            } else {
              defaultHealthState.recordFailure(candidate.account.id, classified.category);
            }

            // Non-retryable errors (e.g. client error) fail immediately without fallback
            if (!classified.retryable) {
              throw new GatewayError({
                code:
                  classified.category === 'auth_failed'
                    ? ErrorCode.ALL_CANDIDATES_FAILED
                    : ErrorCode.INVALID_REQUEST,
                message: classified.message,
                status: classified.statusCode ?? 400,
              });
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
        }

        // All candidates failed before commit (§6.7)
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
          tokensIn: null,
          tokensOut: null,
          attempts,
          fallbackCount: attemptCount > 0 ? attemptCount - 1 : 0,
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
      } finally {
        releaseSlot();
      }
    },
  );

  await Promise.resolve();
}
