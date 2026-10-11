/**
 * Inference API routes — /v1/*
 *
 * Phase 1: Stub routes that return proper 503 (config_unavailable)
 * until the snapshot is loaded and providers are configured.
 *
 * FR-4.12: Unimplemented endpoints return 404 unsupported_endpoint.
 * FR-10.3: Service never starts with empty or default configuration.
 */

import type { FastifyInstance } from 'fastify';
import { ErrorCode } from '@manifold/shared';
import { GatewayError } from '../../middleware/gateway-error.js';
import { healthTracker } from '../../observability/index.js';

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
  // Guard: supported /v1 routes require a loaded snapshot
  fastify.addHook('onRequest', async (request, _reply) => {
    // Unsupported routes return 404 regardless of snapshot availability
    const isUnsupported = UNSUPPORTED_ENDPOINTS.some(
      (prefix) =>
        request.url === prefix ||
        (prefix.endsWith('/*') && request.url.startsWith(prefix.slice(0, -2))),
    );
    if (isUnsupported) return;

    if (!healthTracker.isReady()) {
      throw new GatewayError({
        code: ErrorCode.CONFIG_UNAVAILABLE,
        message: 'Gateway configuration is not yet available. Please retry shortly.',
        retryable: true,
        retryAfter: 5,
      });
    }
  });

  /**
   * GET /v1/models — list available models
   * Stub: will be implemented in Phase 3
   */
  fastify.get('/v1/models', async (_request, reply) => {
    return reply.status(200).send({
      object: 'list',
      data: [],
    });
  });

  /**
   * POST /v1/chat/completions — chat completions
   * Stub: will be implemented in Phase 3
   */
  fastify.post('/v1/chat/completions', async (_request, _reply) => {
    throw new GatewayError({
      code: ErrorCode.CONFIG_UNAVAILABLE,
      message: 'Chat completions endpoint is not yet configured. Complete gateway setup first.',
      retryable: true,
      retryAfter: 10,
    });
  });

  // Unsupported endpoints — explicit 404 instead of unpredictable behavior
  for (const path of UNSUPPORTED_ENDPOINTS) {
    fastify.all(path, async (request, _reply) => {
      throw new GatewayError({
        code: ErrorCode.UNSUPPORTED_ENDPOINT,
        message: `${request.method} ${request.url} is not supported by this gateway`,
      });
    });
  }

  await Promise.resolve();
}
