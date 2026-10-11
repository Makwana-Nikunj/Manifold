import type { FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCode } from '@manifold/shared';
import { getConfig } from '../config/index.js';
import {
  SESSION_COOKIE_NAME,
  type SessionPayload,
  verifySessionToken,
} from '../services/admin-auth.js';
import { GatewayError } from './gateway-error.js';

declare module 'fastify' {
  interface FastifyRequest {
    adminSession?: SessionPayload;
  }
}

/**
 * PreHandler hook: verifies the signed admin session cookie (§6.10, §6.12).
 */
export async function authenticateAdminSession(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  await Promise.resolve();
  const config = getConfig();
  const token = request.cookies[SESSION_COOKIE_NAME];

  if (!token) {
    throw new GatewayError({
      code: ErrorCode.UNAUTHORIZED,
      message: 'Admin session required',
      status: 401,
    });
  }

  const payload = verifySessionToken(token, config.SESSION_SECRET);
  if (!payload) {
    throw new GatewayError({
      code: ErrorCode.UNAUTHORIZED,
      message: 'Invalid or expired admin session',
      status: 401,
    });
  }

  request.adminSession = payload;
}

/**
 * PreHandler hook: verifies Origin header on state-changing admin requests (§6.10).
 * Protects against CSRF attacks.
 */
export async function verifyAdminOrigin(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  await Promise.resolve();
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return;
  }

  const originHeader = request.headers['origin'];
  if (!originHeader || typeof originHeader !== 'string') {
    throw new GatewayError({
      code: ErrorCode.FORBIDDEN,
      message: 'Missing Origin header on state-changing request',
      status: 403,
    });
  }

  const config = getConfig();
  const expectedOrigin = new URL(config.PUBLIC_ORIGIN).origin;
  const requestOrigin = new URL(originHeader).origin;

  if (requestOrigin === expectedOrigin) {
    return;
  }

  // In dev / test environments, accept localhost and 127.0.0.1
  if (config.NODE_ENV !== 'production' || config.APP_ENV === 'dev') {
    const isLocalhost =
      requestOrigin.startsWith('http://localhost:') ||
      requestOrigin.startsWith('http://127.0.0.1:');
    if (isLocalhost) {
      return;
    }
  }

  throw new GatewayError({
    code: ErrorCode.FORBIDDEN,
    message: `Origin '${originHeader}' is not authorized`,
    status: 403,
  });
}
