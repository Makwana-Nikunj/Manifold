import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCode, UsageQuerySchema, UsageSummaryQuerySchema } from '@manifold/shared';
import { getDb } from '../../db/client.js';
import { usageRepo } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { defaultUsageBuffer } from '../../services/usage-buffer.js';

export async function adminUsageRoutes(fastify: FastifyInstance) {
  // 1. GET /api/admin/usage (Keyset paginated with combo_id and strategy filters)
  fastify.get('/api/admin/usage', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    reply.header('Pragma', 'no-cache');

    const parseResult = UsageQuerySchema.safeParse(request.query);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid query parameters',
        status: 400,
      });
    }

    // Flush any pending in-memory buffer events before querying database
    await defaultUsageBuffer.flush();

    const { limit, cursor, keyId, provider, status, errorCategory, comboId, strategy } = parseResult.data;
    const db = getDb();

    const { items, nextCursor } = await usageRepo.queryEvents(db, {
      limit,
      cursor,
      keyId,
      provider,
      status,
      errorCategory,
      comboId,
      strategy,
    });

    return await reply.status(200).send({
      items,
      nextCursor: nextCursor ?? null,
      count: items.length,
    });
  });

  // 2. GET /api/admin/usage/summary (SQL Aggregates with combo and strategy filtering)
  fastify.get('/api/admin/usage/summary', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    reply.header('Pragma', 'no-cache');

    // Flush any pending in-memory buffer events before calculating summary
    await defaultUsageBuffer.flush();

    const parseResult = UsageSummaryQuerySchema.safeParse(request.query);
    const filters = parseResult.success ? parseResult.data : undefined;
    const db = getDb();
    const summary = await usageRepo.querySummary(db, filters);
    return await reply.status(200).send(summary);
  });

  // 3. GET /api/admin/usage/:id/steps (Step drill-down for orchestrator and multi-call runs)
  fastify.get<{ Params: { id: string } }>(
    '/api/admin/usage/:id/steps',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const db = getDb();
      const steps = await usageRepo.getStepsForEvent(db, id);
      return await reply.status(200).send({ steps });
    },
  );

  await Promise.resolve();
}
