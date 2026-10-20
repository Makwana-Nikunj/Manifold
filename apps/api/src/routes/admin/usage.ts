import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ErrorCode,
  UsageQuerySchema,
  UsageSummaryQuerySchema,
  UsageTimeseriesQuerySchema,
} from '@manifold/shared';
import { getDb } from '../../db/client.js';
import { usageRepo } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { defaultUsageBuffer } from '../../services/usage-buffer.js';
import { activeRequestTracker } from '../../services/active-requests.js';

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

  // 3. GET /api/admin/usage/timeseries (Day-wise / week-wise / month-wise token & request analytics)
  fastify.get('/api/admin/usage/timeseries', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    reply.header('Pragma', 'no-cache');

    // Flush any pending in-memory buffer events before calculating timeseries
    await defaultUsageBuffer.flush();

    const parseResult = UsageTimeseriesQuerySchema.safeParse(request.query);
    const query = parseResult.success ? parseResult.data : { granularity: 'day' as const };
    const db = getDb();

    const timeseries = await usageRepo.queryTimeseries(db, query);
    return await reply.status(200).send(timeseries);
  });

  // 4. GET /api/admin/usage/:id/steps (Step drill-down for orchestrator and multi-call runs)
  fastify.get<{ Params: { id: string } }>(
    '/api/admin/usage/:id/steps',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const db = getDb();
      const steps = await usageRepo.getStepsForEvent(db, id);
      return await reply.status(200).send({ steps });
    },
  );

  // 5. GET /api/admin/active-requests (Live in-flight requests snapshot)
  fastify.get('/api/admin/active-requests', async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    return await reply.status(200).send({
      active: activeRequestTracker.getActive(),
      recent: activeRequestTracker.getRecent(),
    });
  });

  // 6. GET /api/admin/events/stream (Live SSE feed for instant streaming request visualization)
  fastify.get('/api/admin/events/stream', async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.raw.statusCode = 200;
    reply.raw.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    reply.raw.setHeader('Cache-Control', 'no-cache, no-transform');
    reply.raw.setHeader('Connection', 'keep-alive');
    reply.raw.setHeader('X-Accel-Buffering', 'no');

    const sendPayload = (data: { active: any[]; recent: any[] }) => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    // Push initial active state immediately upon connect
    sendPayload({
      active: activeRequestTracker.getActive(),
      recent: activeRequestTracker.getRecent(),
    });

    const onChange = (data: { active: any[]; recent: any[] }) => {
      sendPayload(data);
    };

    activeRequestTracker.on('change', onChange);

    const pingInterval = setInterval(() => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(': heartbeat\n\n');
      }
    }, 15000);
    pingInterval.unref();

    reply.raw.on('close', () => {
      clearInterval(pingInterval);
      activeRequestTracker.off('change', onChange);
    });

    return await reply;
  });

  await Promise.resolve();
}
