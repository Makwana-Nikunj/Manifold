/**
 * Fastify server builder — assembles the application.
 *
 * Registers plugins, middleware, and routes.
 * Configures helmet, body limits, and static file serving.
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyHelmet from '@fastify/helmet';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { MAX_REQUEST_BODY_SIZE, ErrorCode } from '@manifold/shared';
import { getConfig } from './config/index.js';
import { logger } from './observability/index.js';
import { requestIdPlugin, errorHandlerPlugin } from './middleware/index.js';
import { healthRoutes } from './routes/health/index.js';
import { v1Routes } from './routes/v1/index.js';
import { adminRoutes } from './routes/admin/index.js';
import { gatewayComboRoutes } from './routes/gateway/combos.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export async function buildServer(opts?: { rateLimitMax?: number }) {
  const config = getConfig();

  const server: FastifyInstance = Fastify({
    logger: false,
    bodyLimit: MAX_REQUEST_BODY_SIZE,
    genReqId: () => '', // Overridden by our request-id plugin
    trustProxy: true,
  });

  // --- Plugins ---

  // Request ID (must be first)
  await server.register(requestIdPlugin);

  // Security headers: strict CSP for the dashboard (§6.12, Task 5.10)
  await server.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });

  // Cookie support (for admin sessions in Phase 5)
  await server.register(fastifyCookie, {
    secret: config.SESSION_SECRET,
  });

  // Global rate limiting (disabled by default; opt in via ENABLE_RATE_LIMITING=true or explicit test rateLimitMax)
  if (config.ENABLE_RATE_LIMITING || opts?.rateLimitMax !== undefined) {
    const envMax = process.env['GLOBAL_RATE_LIMIT_MAX']
      ? parseInt(process.env['GLOBAL_RATE_LIMIT_MAX'], 10)
      : undefined;
    await server.register(fastifyRateLimit, {
      max: opts?.rateLimitMax ?? envMax ?? 100,
      timeWindow: '1 minute',
      allowList: [],
      keyGenerator: (request) => {
        // Rate limit by IP for now; per-key limiting comes in Phase 3
        return request.ip;
      },
    });
  }

  // Error handler (after plugins, before routes)
  await server.register(errorHandlerPlugin);

  // --- Request logging ---
  server.addHook('onResponse', (request, reply, done) => {
    logger.info(
      {
        requestId: request.id,
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        responseTime: Math.round(reply.elapsedTime),
      },
      'request completed',
    );
    done();
  });

  // --- Routes ---
  await server.register(healthRoutes);
  await server.register(v1Routes);
  await server.register(adminRoutes);
  await server.register(gatewayComboRoutes);

  // --- Static file serving (React build) ---
  // Serve the built React app from apps/web/dist if it exists
  const webDistPath = join(__dirname, '..', '..', '..', 'web', 'dist');
  // Also check relative to the built API dist folder
  const webDistPathAlt = join(__dirname, '..', '..', 'web', 'dist');

  const staticPath = existsSync(webDistPath)
    ? webDistPath
    : existsSync(webDistPathAlt)
      ? webDistPathAlt
      : null;

  if (staticPath) {
    await server.register(fastifyStatic, {
      root: staticPath,
      prefix: '/',
      wildcard: false,
    });
  }

  // 404 handler — with SPA fallback for non-API GET requests when static assets are present
  server.setNotFoundHandler((request, reply) => {
    // Only serve index.html for non-API GET requests
    if (
      staticPath &&
      request.method === 'GET' &&
      !request.url.startsWith('/v1/') &&
      !request.url.startsWith('/api/') &&
      !request.url.startsWith('/health/')
    ) {
      return reply.sendFile('index.html');
    }

    if (request.url.includes('/messages')) {
      void reply.header('anthropic-version', '2023-06-01');
      return reply.status(404).send({
        type: 'error',
        error: {
          type: 'not_found_error',
          message: `${request.method} ${request.url} is not supported`,
        },
      });
    }

    return reply.status(404).send({
      error: {
        message: `${request.method} ${request.url} is not supported`,
        type: 'invalid_request_error',
        code: ErrorCode.UNSUPPORTED_ENDPOINT,
        param: null,
      },
      request_id: request.id,
    });
  });

  return server;
}
