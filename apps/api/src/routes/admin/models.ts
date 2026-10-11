import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CreateModelSchema, ErrorCode, UpdateModelSchema } from '@manifold/shared';
import { getDb } from '../../db/client.js';
import { modelsRepo } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { getSnapshotManager } from '../../snapshot/index.js';

export async function adminModelRoutes(fastify: FastifyInstance) {
  // 1. GET /api/admin/models
  fastify.get('/api/admin/models', async (_request: FastifyRequest, reply: FastifyReply) => {
    const db = getDb();
    const all = await modelsRepo.getAll(db);
    return await reply.status(200).send(all);
  });

  // 2. POST /api/admin/models
  fastify.post('/api/admin/models', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = CreateModelSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid model payload',
        status: 400,
      });
    }

    const {
      provider,
      modelId,
      displayName,
      contextLimit,
      maxOutputTokens,
      capabilities,
      priceInputPerMtok,
      priceOutputPerMtok,
      priceCurrency,
      priceSource,
      enabled,
      source,
    } = parseResult.data;
    const db = getDb();
    const id = parseResult.data.id || `${provider}/${modelId}`;

    const { model } = await modelsRepo.upsert(
      db,
      {
        id,
        provider,
        modelId,
        displayName,
        contextLimit: contextLimit ?? null,
        maxOutputTokens: maxOutputTokens ?? null,
        capabilities,
        priceInputPerMtok: priceInputPerMtok ?? null,
        priceOutputPerMtok: priceOutputPerMtok ?? null,
        priceCurrency: priceCurrency ?? 'USD',
        priceSource: priceSource ?? null,
        priceUpdatedAt: priceInputPerMtok != null || priceOutputPerMtok != null ? new Date() : null,
        enabled,
        source,
      },
      {
        action: 'create_model',
        actor: 'admin',
        targetType: 'model',
        targetId: id,
        details: { provider, modelId, displayName },
      },
    );

    await getSnapshotManager()?.refresh();

    return await reply.status(201).send(model);
  });

  // 3. PATCH /api/admin/models/:id
  fastify.patch(
    '/api/admin/models/*',
    async (request: FastifyRequest<{ Params: { '*': string } }>, reply: FastifyReply) => {
      // Use wildcard params because model IDs contain slashes (e.g. openai/gpt-4o)
      const id = request.params['*'];
      if (!id) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: 'Model ID is required',
          status: 400,
        });
      }

      const parseResult = UpdateModelSchema.safeParse(request.body);
      if (!parseResult.success) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: parseResult.error.errors[0]?.message ?? 'Invalid update payload',
          status: 400,
        });
      }

      const db = getDb();
      const existing = await modelsRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Model "${id}" not found`,
          status: 404,
        });
      }

      const updateData: Parameters<typeof modelsRepo.update>[2] = {};
      const {
        displayName,
        contextLimit,
        maxOutputTokens,
        capabilities,
        priceInputPerMtok,
        priceOutputPerMtok,
        priceCurrency,
        priceSource,
        enabled,
      } = parseResult.data;

      if (displayName !== undefined) updateData.displayName = displayName;
      if (contextLimit !== undefined) updateData.contextLimit = contextLimit;
      if (maxOutputTokens !== undefined) updateData.maxOutputTokens = maxOutputTokens;
      if (capabilities !== undefined) updateData.capabilities = capabilities;
      if (priceInputPerMtok !== undefined) updateData.priceInputPerMtok = priceInputPerMtok;
      if (priceOutputPerMtok !== undefined) updateData.priceOutputPerMtok = priceOutputPerMtok;
      if (priceCurrency !== undefined && priceCurrency !== null) updateData.priceCurrency = priceCurrency;
      if (priceSource !== undefined) updateData.priceSource = priceSource;
      if (priceInputPerMtok !== undefined || priceOutputPerMtok !== undefined) {
        updateData.priceUpdatedAt = new Date();
      }
      if (enabled !== undefined) updateData.enabled = enabled;

      const { model } = await modelsRepo.update(db, id, updateData, {
        action: 'update_model',
        actor: 'admin',
        targetType: 'model',
        targetId: id,
        details: { displayName, contextLimit, enabled },
      });

      if (!model) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Model "${id}" not found`,
          status: 404,
        });
      }

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send(model);
    },
  );

  // 4. DELETE /api/admin/models/:id
  fastify.delete(
    '/api/admin/models/*',
    async (request: FastifyRequest<{ Params: { '*': string } }>, reply: FastifyReply) => {
      const id = request.params['*'];
      if (!id) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: 'Model ID is required',
          status: 400,
        });
      }

      const db = getDb();
      const existing = await modelsRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Model "${id}" not found`,
          status: 404,
        });
      }

      await modelsRepo.delete(db, id, {
        action: 'delete_model',
        actor: 'admin',
        targetType: 'model',
        targetId: id,
        details: { provider: existing.provider, modelId: existing.modelId },
      });

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({ status: 'ok', id });
    },
  );

  await Promise.resolve();
}
