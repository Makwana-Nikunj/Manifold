import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ErrorCode } from '@manifold/shared';
import { getConfig } from '../../config/index.js';
import { getDb } from '../../db/client.js';
import { auditRepo } from '../../db/repositories.js';
import { authenticateAdminSession } from '../../middleware/admin-auth.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { logger } from '../../observability/index.js';
import {
  createSessionToken,
  defaultLockout,
  SESSION_COOKIE_NAME,
  verifyAdminPassword,
} from '../../services/admin-auth.js';

const AdminLoginSchema = z.object({
  password: z.string().min(1, 'Password is required'),
});

export async function adminAuthRoutes(fastify: FastifyInstance) {
  // 1. POST /api/admin/login (§6.10, §6.12, Task 5.1)
  fastify.post('/api/admin/login', async (request: FastifyRequest, reply: FastifyReply) => {
    const config = getConfig();
    const ip = request.ip;

    // Check progressive lockout
    const lockout = defaultLockout.check(ip);
    if (lockout.locked) {
      reply.header('Retry-After', String(lockout.retryAfterSeconds));
      throw new GatewayError({
        code: ErrorCode.RATE_LIMITED,
        message: `Too many failed login attempts. Please retry after ${lockout.retryAfterSeconds} seconds.`,
        status: 429,
        retryAfter: lockout.retryAfterSeconds,
      });
    }

    // Validate request body
    const parseResult = AdminLoginSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid request body',
        status: 400,
      });
    }

    const { password } = parseResult.data;
    const isValid = await verifyAdminPassword(password, config.ADMIN_PASSWORD_HASH);

    if (!isValid) {
      const failStatus = defaultLockout.recordFailure(ip);
      logger.warn({ ip, attempts: failStatus.attempts }, 'Failed admin login attempt');

      if (failStatus.locked) {
        reply.header('Retry-After', String(failStatus.retryAfterSeconds));
        throw new GatewayError({
          code: ErrorCode.RATE_LIMITED,
          message: `Too many failed login attempts. Locked out for ${failStatus.retryAfterSeconds} seconds.`,
          status: 429,
          retryAfter: failStatus.retryAfterSeconds,
        });
      }

      throw new GatewayError({
        code: ErrorCode.INVALID_ADMIN_CREDENTIALS,
        message: 'Invalid admin credentials',
        status: 401,
      });
    }

    // Login success: reset lockout counters
    defaultLockout.reset(ip);

    // Create stateless signed session token (7-day validity)
    const token = createSessionToken(config.SESSION_SECRET);

    reply.setCookie(SESSION_COOKIE_NAME, token, {
      path: '/',
      httpOnly: true,
      secure: config.APP_ENV === 'prod',
      sameSite: 'strict',
      maxAge: 7 * 24 * 3600,
    });

    // Asynchronously record audit log without blocking response
    try {
      const db = getDb();
      auditRepo.log(db, 'admin_login', 'admin', 'auth', undefined, { ip }).catch((err: unknown) => {
        logger.warn({ err }, 'Failed to record admin login audit');
      });
    } catch {
      // Database not initialized (e.g. in tests) or temporarily unreachable
    }

    return await reply.status(200).send({
      status: 'ok',
      user: { role: 'admin' },
    });
  });

  // 2. POST /api/admin/logout (§6.12)
  fastify.post('/api/admin/logout', async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.clearCookie(SESSION_COOKIE_NAME, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
    });

    return await reply.status(200).send({ status: 'ok' });
  });

  // 3. GET /api/admin/me (§6.12)
  fastify.get(
    '/api/admin/me',
    { preHandler: authenticateAdminSession },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      return await reply.status(200).send({
        authenticated: true,
        role: 'admin',
      });
    },
  );

  await Promise.resolve();
}
