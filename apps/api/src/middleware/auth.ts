import type { FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCode } from '@manifold/shared';
import { getConfig } from '../config/index.js';
import type { ApiKey } from '../db/repositories.js';
import { defaultInFlightRegistry } from '../services/in-flight-registry.js';
import { parseGatewayKey, verifyKeySecret } from '../services/key-service.js';
import { getSnapshotManager } from '../snapshot/index.js';
import { GatewayError } from './gateway-error.js';

declare module 'fastify' {
  interface FastifyRequest {
    gatewayKey?: ApiKey;
    abortController?: AbortController;
  }
}

/**
 * Gateway API Key authentication middleware (§6.10, §6.14).
 *
 * 1. Parses Authorization: Bearer gw_<env>_<id>_<secret>
 * 2. Checks env marker matches APP_ENV
 * 3. In-memory snapshot lookup
 * 4. Constant-time hash verification
 * 5. Revoked / expired check
 * 6. In-flight registration with race-safety double-check (§6.9)
 */
export async function authenticateGatewayKey(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  let rawKey: string | undefined;
  const authHeader = request.headers['authorization'];
  const xApiKey = request.headers['x-api-key'];

  if (typeof xApiKey === 'string' && xApiKey.trim()) {
    rawKey = xApiKey.trim();
  } else if (authHeader && authHeader.startsWith('Bearer ')) {
    rawKey = authHeader.slice(7).trim();
  }

  if (!rawKey) {
    throw new GatewayError({
      code: ErrorCode.INVALID_API_KEY,
      message:
        "Missing or malformed Authorization header. Expected 'Bearer gw_<env>_<id>_<secret>' or 'x-api-key: gw_<env>_<id>_<secret>'",
      status: 401,
    });
  }

  const config = getConfig();

  // 1. Parse & validate format + environment marker
  const parsed = parseGatewayKey(rawKey, config.APP_ENV);

  // 2. Snapshot lookup
  const snapshotManager = getSnapshotManager();
  const snapshot = snapshotManager?.getSnapshot();
  if (!snapshot) {
    throw new GatewayError({
      code: ErrorCode.CONFIG_UNAVAILABLE,
      message: 'Gateway configuration is currently unavailable. Please retry shortly.',
      retryable: true,
      retryAfter: 5,
      status: 503,
    });
  }

  const keyRecord = snapshot.apiKeys.get(parsed.id);
  if (!keyRecord) {
    throw new GatewayError({
      code: ErrorCode.INVALID_API_KEY,
      message: 'API key not found',
      status: 401,
    });
  }

  // 3. Constant-time hash compare
  if (!verifyKeySecret(parsed.secret, keyRecord.keyHash)) {
    throw new GatewayError({
      code: ErrorCode.INVALID_API_KEY,
      message: 'Invalid API key credentials',
      status: 401,
    });
  }

  // 4. Revocation check
  if (keyRecord.revokedAt) {
    throw new GatewayError({
      code: ErrorCode.KEY_REVOKED,
      message: 'Gateway key was revoked',
      status: 401,
    });
  }

  // 5. Expiry check
  if (keyRecord.expiresAt && keyRecord.expiresAt.getTime() <= Date.now()) {
    throw new GatewayError({
      code: ErrorCode.KEY_EXPIRED,
      message: 'Gateway key has expired',
      status: 401,
    });
  }

  // 6. In-flight registration with race safety double-check (§6.9)
  const controller = new AbortController();

  // Propagate client disconnect to abort upstream
  request.raw.on('close', () => {
    if (!reply.raw.writableEnded) {
      controller.abort('Client disconnected');
    }
  });

  const unregister = defaultInFlightRegistry.register(keyRecord.id, controller);

  // Race safety: re-check revoked flag from latest snapshot immediately after registration
  const freshSnapshot = snapshotManager?.getSnapshot();
  const freshKeyRecord = freshSnapshot?.apiKeys.get(parsed.id);
  if (freshKeyRecord?.revokedAt) {
    unregister();
    controller.abort('Gateway key was revoked');
    throw new GatewayError({
      code: ErrorCode.KEY_REVOKED,
      message: 'Gateway key was revoked',
      status: 401,
    });
  }

  // Ensure unregistration when response finishes
  reply.raw.on('finish', () => {
    unregister();
  });
  reply.raw.on('close', () => {
    unregister();
  });

  request.gatewayKey = keyRecord;
  request.abortController = controller;

  await Promise.resolve();
}
