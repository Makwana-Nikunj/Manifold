/**
 * Admin API routes — /api/admin/*
 *
 * Phase 1: Placeholder. Admin routes will NOT be registered
 * until authentication is implemented in Phase 5.
 *
 * Rule R-10: No admin route ships before the authentication that protects it.
 */

import type { FastifyInstance } from 'fastify';
import { ErrorCode } from '@manifold/shared';
import { GatewayError } from '../../middleware/gateway-error.js';

export async function adminRoutes(fastify: FastifyInstance) {
  // Catch-all: admin routes are not available yet
  fastify.all('/api/admin/*', async (request, _reply) => {
    throw new GatewayError({
      code: ErrorCode.UNSUPPORTED_ENDPOINT,
      message: `Admin API is not yet available. ${request.method} ${request.url}`,
    });
  });

  await Promise.resolve();
}
