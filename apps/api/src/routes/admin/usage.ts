import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCode, UsageQuerySchema } from '@manifold/shared';
import { getDb } from '../../db/client.js';
import { usageRepo } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';

export async function adminUsageRoutes(fastify: FastifyInstance) {
  // 1. GET /api/admin/usage (Keyset paginated)
  fastify.get('/api/admin/usage', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = UsageQuerySchema.safeParse(request.query);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid query parameters',
        status: 400,
      });
    }

    const { limit, cursor, keyId, provider, status, errorCategory } = parseResult.data;
    const db = getDb();

    const { items, nextCursor } = await usageRepo.queryEvents(db, {
      limit,
      cursor,
      keyId,
      provider,
      status,
      errorCategory,
    });

    return await reply.status(200).send({
      items,
      nextCursor: nextCursor ?? null,
      count: items.length,
    });
  });

  // 2. GET /api/admin/usage/summary (SQL Aggregates)
  fastify.get('/api/admin/usage/summary', async (_request: FastifyRequest, reply: FastifyReply) => {
    const db = getDb();
    const summary = await usageRepo.querySummary(db);
    return await reply.status(200).send(summary);
  });

  await Promise.resolve();
}
