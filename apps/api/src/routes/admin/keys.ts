import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CreateKeySchema, ErrorCode, RotateKeySchema } from '@manifold/shared';
import { getConfig } from '../../config/index.js';
import { getDb } from '../../db/client.js';
import { keysRepo, type ApiKey } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { defaultInFlightRegistry } from '../../services/in-flight-registry.js';
import { generateGatewayKey } from '../../services/key-service.js';
import { getSnapshotManager } from '../../snapshot/index.js';

function sanitizeKey(key: ApiKey) {
  return {
    id: key.id,
    label: key.label,
    scope: key.scope,
    createdAt: key.createdAt,
    lastUsedAt: key.lastUsedAt,
    expiresAt: key.expiresAt,
    revokedAt: key.revokedAt,
  };
}

export async function adminKeyRoutes(fastify: FastifyInstance) {
  // 1. GET /api/admin/keys
  fastify.get('/api/admin/keys', async (_request: FastifyRequest, reply: FastifyReply) => {
    const snapshot = getSnapshotManager()?.getSnapshot();
    if (snapshot) {
      return await reply.status(200).send(Array.from(snapshot.apiKeys.values()).map(sanitizeKey));
    }
    const db = getDb();
    const all = await keysRepo.getAll(db);
    return await reply.status(200).send(all.map(sanitizeKey));
  });

  // 2. POST /api/admin/keys
  fastify.post('/api/admin/keys', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = CreateKeySchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid key payload',
        status: 400,
      });
    }

    const { label, scope, expiresAt } = parseResult.data;
    const config = getConfig();

    const generated = generateGatewayKey(config.APP_ENV, label, {
      scope: scope ?? null,
      expiresAt: expiresAt ?? null,
    });

    const db = getDb();
    const { key } = await keysRepo.create(
      db,
      {
        id: generated.id,
        label: generated.label,
        keyHash: generated.keyHash,
        scope: generated.scope,
        expiresAt: generated.expiresAt,
      },
      {
        action: 'create_api_key',
        actor: 'admin',
        targetType: 'api_key',
        targetId: generated.id,
        details: { label: generated.label },
      },
    );

    await getSnapshotManager()?.refresh();

    return await reply.status(201).send({
      key: sanitizeKey(key),
      rawKey: generated.rawKey,
    });
  });

  // 3. POST /api/admin/keys/:id/revoke (§6.9, Rule R-10)
  fastify.post(
    '/api/admin/keys/:id/revoke',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const db = getDb();
      const existing = await keysRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `API key "${id}" not found`,
          status: 404,
        });
      }

      const { key } = await keysRepo.revoke(db, id, {
        action: 'revoke_api_key',
        actor: 'admin',
        targetType: 'api_key',
        targetId: id,
        details: { label: existing.label },
      });

      // 1. Immediately abort every active in-flight request for this key
      const abortedCount = defaultInFlightRegistry.abortAll(id, 'Gateway key revoked');

      // 2. Refresh in-memory snapshot immediately
      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({
        status: 'ok',
        key: key ? sanitizeKey(key) : null,
        abortedRequests: abortedCount,
      });
    },
  );

  // 4. POST /api/admin/keys/:id/rotate
  fastify.post(
    '/api/admin/keys/:id/rotate',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const parseResult = RotateKeySchema.safeParse(request.body ?? {});
      if (!parseResult.success) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: parseResult.error.errors[0]?.message ?? 'Invalid rotate payload',
          status: 400,
        });
      }

      const { gracePeriodSeconds } = parseResult.data;
      const db = getDb();
      const existing = await keysRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `API key "${id}" not found`,
          status: 404,
        });
      }

      const config = getConfig();
      const newLabel = `${existing.label} (rotated)`;
      const generated = generateGatewayKey(config.APP_ENV, newLabel, {
        scope: existing.scope,
      });

      const { oldKey, newKey } = await keysRepo.rotate(
        db,
        id,
        {
          id: generated.id,
          label: generated.label,
          keyHash: generated.keyHash,
          scope: generated.scope,
          expiresAt: null,
        },
        gracePeriodSeconds,
        {
          action: 'rotate_api_key',
          actor: 'admin',
          targetType: 'api_key',
          targetId: id,
          details: {
            oldKeyId: id,
            newKeyId: generated.id,
            gracePeriodSeconds,
          },
        },
      );

      // If immediate rotation (no grace period), abort in-flight requests for old key
      let abortedCount = 0;
      if (gracePeriodSeconds === 0) {
        abortedCount = defaultInFlightRegistry.abortAll(id, 'Gateway key rotated immediately');
      }

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({
        status: 'ok',
        oldKey: oldKey ? sanitizeKey(oldKey) : null,
        newKey: sanitizeKey(newKey),
        rawKey: generated.rawKey,
        abortedRequests: abortedCount,
      });
    },
  );

  // 5. DELETE /api/admin/keys/:id
  fastify.delete(
    '/api/admin/keys/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const db = getDb();
      const existing = await keysRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `API key "${id}" not found`,
          status: 404,
        });
      }

      await keysRepo.delete(db, id, {
        action: 'delete_api_key',
        actor: 'admin',
        targetType: 'api_key',
        targetId: id,
        details: { label: existing.label },
      });

      defaultInFlightRegistry.abortAll(id, 'Gateway key deleted');
      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({ status: 'ok', id });
    },
  );

  await Promise.resolve();
}
