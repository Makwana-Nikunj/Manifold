import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ErrorCode,
  OAuthCompleteBodySchema,
  OAuthStartBodySchema,
} from '@manifold/shared';
import { getDb } from '../../db/client.js';
import { accountsRepo } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { logger } from '../../observability/index.js';
import {
  getFlowStore,
  getOAuthCoordinator,
  OAuthError,
} from '../../services/oauth/index.js';

const FlowParamsSchema = z.object({
  id: z.string().min(1),
});

const PresetParamsSchema = z.object({
  preset: z.string().min(1),
});

const AccountParamsSchema = z.object({
  id: z.string().min(1),
});

function handleOAuthError(err: unknown, reply: FastifyReply) {
  if (err instanceof OAuthError) {
    return reply.status(err.statusCode).send({
      error: {
        code: err.code,
        message: err.message,
        type: 'oauth_error',
      },
    });
  }

  const errObj = err as Error & { cause?: Error & { code?: string; hostname?: string; message?: string } };
  let message = errObj.message ?? 'Unknown OAuth error';
  if (errObj.cause?.code === 'ENOTFOUND' && errObj.cause.hostname) {
    message = `Cannot resolve provider host '${errObj.cause.hostname}'. Please check provider configuration or set its environment URL.`;
  } else if (errObj.cause?.message) {
    message += ` (${errObj.cause.message})`;
  } else if (errObj.cause?.code) {
    message += ` (${errObj.cause.code}${errObj.cause.hostname ? `: ${errObj.cause.hostname}` : ''})`;
  }

  logger.error({ err }, 'Unexpected OAuth route error');
  return reply.status(502).send({
    error: {
      code: 'oauth_provider_error',
      message: `OAuth operation failed: ${message}`,
      type: 'oauth_error',
    },
  });
}

export async function adminOAuthRoutes(fastify: FastifyInstance): Promise<void> {
  // 1. POST /api/admin/oauth/:preset/start (§6.3, Phase 16)
  fastify.post(
    '/api/admin/oauth/:preset/start',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const coordinator = getOAuthCoordinator();
      const sessionId = request.adminSession?.sessionId;
      if (!sessionId) {
        throw new GatewayError({ code: ErrorCode.UNAUTHORIZED, message: 'Admin session required', status: 401 });
      }

      const paramsRes = PresetParamsSchema.safeParse(request.params);
      if (!paramsRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_params', message: 'Invalid preset param' } });
      }

      const bodyRes = OAuthStartBodySchema.safeParse(request.body ?? {});
      if (!bodyRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_body', message: 'Invalid request body' } });
      }

      try {
        const result = await coordinator.startFlow(paramsRes.data.preset, sessionId, {
          accountId: bodyRes.data.accountId,
        });
        return await reply.status(200).send(result);
      } catch (err: unknown) {
        return handleOAuthError(err, reply);
      }
    },
  );

  // 2. POST /api/admin/oauth/complete (§6.3, Phase 16)
  fastify.post(
    '/api/admin/oauth/complete',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const sessionId = request.adminSession?.sessionId;
      if (!sessionId) {
        throw new GatewayError({ code: ErrorCode.UNAUTHORIZED, message: 'Admin session required', status: 401 });
      }

      const bodyRes = OAuthCompleteBodySchema.safeParse(request.body);
      if (!bodyRes.success) {
        return reply.status(400).send({
          error: {
            code: 'invalid_body',
            message: 'Both code and state are required to complete OAuth flow',
          },
        });
      }

      try {
        const coordinator = getOAuthCoordinator();
        const result = await coordinator.completePkceFlow({
          code: bodyRes.data.code,
          state: bodyRes.data.state,
          sessionId,
        });
        return await reply.status(200).send(result);
      } catch (err: unknown) {
        return handleOAuthError(err, reply);
      }
    },
  );

  // 3. GET /api/admin/oauth/flows/:id (§6.3, Rule R-63)
  fastify.get(
    '/api/admin/oauth/flows/:id',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const paramsRes = FlowParamsSchema.safeParse(request.params);
      if (!paramsRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_params', message: 'Invalid flow id' } });
      }

      const flowStore = getFlowStore();
      const flow = await flowStore.getFlow(paramsRes.data.id);
      if (!flow) {
        return reply.status(404).send({
          error: {
            code: 'flow_not_found',
            message: `OAuth flow not found: ${paramsRes.data.id}`,
          },
        });
      }

      // Safe response only (no tokens, codes, verifiers, secrets, R-45)
      return reply.status(200).send({
        flowId: flow.id,
        flowType: flow.flowType,
        status: flow.status,
        accountId: flow.accountId ?? undefined,
        userCode: flow.userCode ?? undefined,
        verificationUri: flow.verificationUri ?? undefined,
        intervalS: flow.intervalS ?? undefined,
        expiresAt: flow.expiresAt.toISOString(),
      });
    },
  );

  // 4. DELETE /api/admin/oauth/flows/:id (§6.3)
  fastify.delete(
    '/api/admin/oauth/flows/:id',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const sessionId = request.adminSession?.sessionId;
      if (!sessionId) {
        throw new GatewayError({ code: ErrorCode.UNAUTHORIZED, message: 'Admin session required', status: 401 });
      }

      const paramsRes = FlowParamsSchema.safeParse(request.params);
      if (!paramsRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_params', message: 'Invalid flow id' } });
      }

      const coordinator = getOAuthCoordinator();
      await coordinator.cancelFlow(paramsRes.data.id, sessionId);
      return reply.status(200).send({ success: true });
    },
  );

  // 5. POST /api/admin/accounts/:id/reconnect (§6.3)
  fastify.post(
    '/api/admin/accounts/:id/reconnect',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const sessionId = request.adminSession?.sessionId;
      if (!sessionId) {
        throw new GatewayError({ code: ErrorCode.UNAUTHORIZED, message: 'Admin session required', status: 401 });
      }

      const paramsRes = AccountParamsSchema.safeParse(request.params);
      if (!paramsRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_params', message: 'Invalid account id' } });
      }

      const db = getDb();
      const coordinator = getOAuthCoordinator();
      const account = await accountsRepo.getById(db, paramsRes.data.id);
      if (!account) {
        return reply.status(404).send({
          error: {
            code: 'account_not_found',
            message: `Account not found: ${paramsRes.data.id}`,
          },
        });
      }

      try {
        const result = await coordinator.startFlow(account.provider, sessionId, {
          accountId: account.id,
        });
        return await reply.status(200).send(result);
      } catch (err: unknown) {
        return handleOAuthError(err, reply);
      }
    },
  );
}
