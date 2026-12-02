import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ErrorCode } from '@manifold/shared';
import { getConfig } from '../../config/index.js';
import { getDb } from '../../db/client.js';
import { settingsRepo, withConfigTransaction } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { getSnapshotManager } from '../../snapshot/index.js';

const UpdateSettingsSchema = z.object({
  key: z.string().min(1),
  value: z.record(z.unknown()),
});

export async function adminSettingRoutes(fastify: FastifyInstance) {
  // 1. GET /api/admin/settings
  fastify.get('/api/admin/settings', async (_request: FastifyRequest, reply: FastifyReply) => {
    const snapshot = getSnapshotManager()?.getSnapshot();
    let configVersion: number;
    let environment: string | null;

    if (snapshot) {
      configVersion = snapshot.version;
      const envFromSnapshot = snapshot.settings['environment'];
      environment =
        typeof envFromSnapshot === 'string' ? envFromSnapshot : getConfig().APP_ENV;
    } else {
      const db = getDb();
      configVersion = await settingsRepo.getConfigVersion(db);
      environment = await settingsRepo.getEnvironment(db);
    }

    return await reply.status(200).send({
      config_version: configVersion,
      environment,
      snapshot: {
        version: snapshot?.version ?? 0,
        loadedAt: snapshot?.loadedAt ?? null,
        stale: snapshot?.stale ?? false,
        staleSince: snapshot?.staleSince ?? null,
      },
    });
  });

  // 2. PATCH /api/admin/settings
  fastify.patch('/api/admin/settings', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = UpdateSettingsSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid settings payload',
        status: 400,
      });
    }

    const { key, value } = parseResult.data;
    if (key === 'environment') {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: 'Cannot mutate environment setting at runtime',
        status: 400,
      });
    }

    const db = getDb();
    const { newVersion } = await withConfigTransaction(
      db,
      {
        action: 'update_setting',
        actor: 'admin',
        targetType: 'setting',
        targetId: key,
        details: { key },
      },
      async (tx) => {
        await settingsRepo.set(tx, key, value);
      },
    );

    await getSnapshotManager()?.refresh();

    return await reply.status(200).send({
      status: 'ok',
      key,
      configVersion: newVersion,
    });
  });

  // 3. POST /api/admin/snapshot/refresh — force immediate in-memory cache reload from DB
  fastify.post(
    '/api/admin/snapshot/refresh',
    async (_request: FastifyRequest, reply: FastifyReply) => {
      const snapshotManager = getSnapshotManager();
      if (!snapshotManager) {
        throw new GatewayError({
          code: ErrorCode.CONFIG_UNAVAILABLE,
          message: 'Snapshot manager unavailable',
          status: 503,
        });
      }

      const snapshot = await snapshotManager.refresh();
      return await reply.status(200).send({
        status: 'ok',
        version: snapshot.version,
        loadedAt: snapshot.loadedAt,
        stale: snapshot.stale,
      });
    },
  );

  await Promise.resolve();
}
