/**
 * Health check routes.
 *
 * FR-11.1: GET /health/live — process liveness only.
 * FR-11.2: GET /health/ready — snapshot loaded and recent DB success.
 *
 * IMPORTANT: Never point the platform health check at /health/ready.
 * During a Neon outage, readiness fails and the platform would restart
 * the service in a loop, throwing away the warm snapshot.
 */

import type { FastifyInstance } from 'fastify';
import { healthTracker } from '../../observability/index.js';

export async function healthRoutes(fastify: FastifyInstance) {
  /**
   * Liveness — is the process running?
   * Always returns 200. The platform health check should use this.
   */
  fastify.get('/health/live', async (_request, reply) => {
    return reply.status(200).send({ status: 'ok' });
  });

  fastify.get('/api/v1/health', async (_request, reply) => {
    return reply.status(200).send({ status: 'ok' });
  });

  fastify.get('/health', async (_request, reply) => {
    return reply.status(200).send({ status: 'ok' });
  });

  /**
   * Readiness — can the service handle requests?
   * Checks: snapshot loaded + recent DB success.
   * No database query per probe (uses cached state).
   */
  fastify.get('/health/ready', async (_request, reply) => {
    const status = healthTracker.getStatus();
    const ready = healthTracker.isReady();

    if (ready) {
      return reply.status(200).send({
        status: 'ok',
        snapshot_age_ms: status.snapshotAge,
        config_stale: status.configStale,
      });
    }

    let reason = 'not_ready';
    if (status.bootstrapRequired) {
      reason = 'bootstrap_required';
    } else if (!status.snapshotLoaded) {
      reason = 'snapshot_not_loaded';
    } else if (status.lastDbSuccess === null) {
      reason = 'db_never_connected';
    } else {
      reason = 'db_connection_stale';
    }

    return reply.status(503).send({
      status: 'not_ready',
      reason,
      snapshot_age_ms: status.snapshotAge,
      config_stale: status.configStale,
    });
  });

  await Promise.resolve();
}
