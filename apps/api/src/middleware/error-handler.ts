/**
 * Global error handler — normalizes all errors into the OpenAI-compatible shape.
 *
 * Rule R-18: One global handler; upstream bodies are never returned raw.
 * FR-4.5: Errors use the OpenAI-compatible shape with a stable code and a request_id.
 */

import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { ErrorCode } from '@manifold/shared';
import { GatewayError } from './gateway-error.js';
import { logger } from '../observability/index.js';
import { formatAnthropicError } from '../routes/v1/anthropic-adapter.js';

async function errorHandlerPlugin(fastify: FastifyInstance) {
  fastify.setErrorHandler((error, request, reply) => {
    const requestId = request.id;
    const isAnthropic = request.url.startsWith('/v1/messages');

    if (isAnthropic) {
      void reply.header('anthropic-version', '2023-06-01');
    }

    // Handle GatewayError (our typed errors)
    if (error instanceof GatewayError) {
      logger.warn(
        { requestId, code: error.code, status: error.status, message: error.message },
        'Gateway error',
      );

      if (error.retryAfter !== null) {
        void reply.header('Retry-After', String(error.retryAfter));
      }

      if (isAnthropic) {
        const { statusCode, payload } = formatAnthropicError(error);
        return reply.status(statusCode).send(payload);
      }

      return reply.status(error.status).send(error.toResponseBody(requestId));
    }

    // Handle Fastify validation errors
    const fastifyErr = error as {
      validation?: Array<{ instancePath?: string; message?: string }>;
      statusCode?: number;
    };

    if (fastifyErr.validation) {
      const message = fastifyErr.validation
        .map((v) => `${v.instancePath || '/'}: ${v.message ?? 'invalid'}`)
        .join('; ');

      if (isAnthropic) {
        return reply.status(400).send({
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message: `Validation error: ${message}`,
          },
        });
      }

      return reply.status(400).send({
        error: {
          message: `Validation error: ${message}`,
          type: 'invalid_request_error',
          code: ErrorCode.INVALID_REQUEST,
          param: fastifyErr.validation[0]?.instancePath?.replace(/^\//, '') || null,
        },
        request_id: requestId,
      });
    }

    // Handle request entity too large
    if (fastifyErr.statusCode === 413) {
      if (isAnthropic) {
        return reply.status(413).send({
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message: 'Request body too large',
          },
        });
      }

      return reply.status(413).send({
        error: {
          message: 'Request body too large',
          type: 'invalid_request_error',
          code: ErrorCode.REQUEST_TOO_LARGE,
          param: null,
        },
        request_id: requestId,
      });
    }

    // Handle rate limiting from @fastify/rate-limit
    if (fastifyErr.statusCode === 429) {
      if (isAnthropic) {
        return reply.status(429).send({
          type: 'error',
          error: {
            type: 'rate_limit_error',
            message: 'Rate limit exceeded. Please slow down.',
          },
        });
      }

      return reply.status(429).send({
        error: {
          message: 'Rate limit exceeded. Please slow down.',
          type: 'invalid_request_error',
          code: ErrorCode.RATE_LIMITED,
          param: null,
        },
        request_id: requestId,
      });
    }

    // Unknown errors — log and return 500 without leaking internals
    const errObj = error instanceof Error ? error : new Error(String(error));
    logger.error(
      {
        requestId,
        err: {
          message: errObj.message,
          stack: errObj.stack,
          name: errObj.name,
        },
      },
      'Unhandled error',
    );

    if (isAnthropic) {
      return reply.status(500).send({
        type: 'error',
        error: {
          type: 'api_error',
          message: 'Internal server error',
        },
      });
    }

    return reply.status(500).send({
      error: {
        message: 'Internal server error',
        type: 'server_error',
        code: 'internal_error',
        param: null,
      },
      request_id: requestId,
    });
  });

  await Promise.resolve();
}

export default fp(errorHandlerPlugin, {
  name: 'error-handler',
  fastify: '5.x',
});
