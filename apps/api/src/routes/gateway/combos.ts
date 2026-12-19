import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCode, MAX_INFERENCE_BODY_SIZE, MAX_STRATEGY_FAN_OUT } from '@manifold/shared';
import type { KeyScope } from '@manifold/shared';
import { getConfig } from '../../config/index.js';
import { authenticateGatewayKey } from '../../middleware/auth.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { defaultOrchestratorRegistry } from '../../services/orchestrator/registry.js';
import { defaultKeyRateLimiter } from '../../services/rate-limiter.js';
import { defaultUsageBuffer } from '../../services/usage-buffer.js';
import { isComboAllowedByKeyScope } from '../../services/router.js';
import { getSnapshotManager } from '../../snapshot/index.js';
import { defaultHealthState } from '../../services/health-state.js';
import { validateChatCompletionRequest } from '../v1/validation.js';

export async function gatewayComboRoutes(fastify: FastifyInstance) {
  // 1. GET /gateway/v1/combos (Discovery endpoint, §6.2)
  fastify.get('/gateway/v1/combos', async (_request: FastifyRequest, reply: FastifyReply) => {
    const snapshot = getSnapshotManager()?.getSnapshot();
    if (!snapshot) {
      throw new GatewayError({
        code: ErrorCode.CONFIG_UNAVAILABLE,
        message: 'Gateway configuration is unavailable',
        status: 503,
      });
    }

    const items = Array.from(snapshot.combos.values()).map((c) => ({
      name: c.name,
      canonical_name: `combo/${c.name}`,
      description: c.description,
      strategy: c.strategy,
      result_type: c.strategy === 'parallel_compare' ? 'combo_run' : 'chat_completion',
      enabled: c.enabled,
      candidates_count: c.candidates.length,
      policy: c.policy,
      budget: c.budget,
    }));

    return await reply.status(200).send({ combos: items });
  });

  // 2. POST /gateway/v1/combos/:name/run (Run endpoint for multi-call orchestrators, §6.2, §12.2)
  fastify.post<{ Params: { name: string } }>(
    '/gateway/v1/combos/:name/run',
    {
      bodyLimit: MAX_INFERENCE_BODY_SIZE,
      preHandler: [authenticateGatewayKey],
    },
    async (request: FastifyRequest<{ Params: { name: string } }>, reply: FastifyReply) => {
      const { name } = request.params;
      const snapshot = getSnapshotManager()?.getSnapshot();
      if (!snapshot) {
        throw new GatewayError({
          code: ErrorCode.CONFIG_UNAVAILABLE,
          message: 'Gateway configuration is unavailable',
          status: 503,
        });
      }

      const combo = snapshot.combos.get(name);
      if (!combo || !combo.enabled) {
        throw new GatewayError({
          code: ErrorCode.MODEL_NOT_FOUND,
          message: `Virtual model 'combo/${name}' does not exist or is disabled`,
          status: 404,
        });
      }

      // Key scope validation
      const keyScope = request.gatewayKey?.scope as KeyScope | null;
      if (keyScope && !isComboAllowedByKeyScope(name, keyScope)) {
        throw new GatewayError({
          code: ErrorCode.FORBIDDEN_MODEL,
          message: `Gateway API key is not authorized to execute virtual model 'combo/${name}'`,
          status: 403,
        });
      }

      const bodyWithModel =
        request.body && typeof request.body === 'object' && !('model' in request.body)
          ? { model: `combo/${name}`, ...(request.body as Record<string, unknown>) }
          : request.body;
      const { request: validatedReq } = validateChatCompletionRequest(bodyWithModel);
      const strategyName = combo.strategy;
      const orchestrator = defaultOrchestratorRegistry.get(strategyName);

      if (!orchestrator) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: `Strategy '${strategyName}' is not an orchestrator strategy`,
          status: 400,
        });
      }

      const startTime = Date.now();
      const plannedCalls = Math.min(combo.candidates.length, MAX_STRATEGY_FAN_OUT);

      // Charge key rate-limit units
      if (getConfig().ENABLE_RATE_LIMITING && request.gatewayKey) {
        const rateCheck = defaultKeyRateLimiter.consume(request.gatewayKey.id, plannedCalls, startTime);
        if (!rateCheck.allowed) {
          reply.header('Retry-After', rateCheck.resetInSeconds);
          throw new GatewayError({
            code: ErrorCode.RATE_LIMITED,
            message: `API key rate limit exceeded. Planned ${plannedCalls} units; remaining: ${rateCheck.remaining}.`,
            status: 429,
            retryable: true,
            retryAfter: rateCheck.resetInSeconds,
          });
        }
      }

      const globalDeadline = startTime + combo.policy.deadlineMs;
      const rootAbortController = request.abortController ?? new AbortController();

      const result = await orchestrator.run({
        comboId: combo.id,
        comboName: name,
        strategy: strategyName,
        strategyConfig: combo.strategyConfig,
        request: validatedReq,
        snapshot,
        health: defaultHealthState,
        globalDeadline,
        requestSignal: rootAbortController.signal,
        now: startTime,
        rootAbortController,
        keyId: request.gatewayKey?.id,
        stream: false,
      });

      // Persist usage event & steps
      const eventId = crypto.randomUUID();
      const firstSuccess = result.steps.find((s) => s.status === 200);

      defaultUsageBuffer.push(
        {
          id: eventId,
          ts: new Date(),
          requestId: request.id,
          keyId: request.gatewayKey?.id ?? null,
          requested: `combo/${name}`,
          selectedProvider: firstSuccess?.provider ?? 'orchestrator',
          selectedModel: firstSuccess?.modelId ?? strategyName,
          accountId: firstSuccess?.accountId ?? null,
          status: result.status === 'failed' ? 502 : 200,
          errorCategory: result.status === 'failed' ? 'all_candidates_failed' : null,
          latencyMs: result.totalLatencyMs,
          ttftMs: null,
          tokensIn: result.steps.reduce((acc, s) => acc + (s.tokensIn ?? 0), 0),
          tokensOut: result.steps.reduce((acc, s) => acc + (s.tokensOut ?? 0), 0),
          attempts: result.steps.map((s) => ({
            provider: s.provider,
            model: s.modelId,
            accountId: s.accountId,
            status: s.status,
            latencyMs: s.latencyMs,
            error: s.error,
          })),
          fallbackCount: 0,
          comboId: combo.id,
          strategy: strategyName,
          upstreamCalls: result.steps.length,
          costAmount: result.steps.reduce((acc, s) => (s.costAmount != null ? acc + s.costAmount : acc), 0),
          costCurrency: 'USD',
          costBasis: result.steps.every((s) => s.costBasis === 'actual') ? 'actual' : 'estimate',
          costCharge: null,
        },
        result.steps.map((s) => ({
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

      return await reply.status(200).send(result.finalData);
    },
  );

  await Promise.resolve();
}
