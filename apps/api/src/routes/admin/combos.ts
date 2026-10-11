import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CreateComboSchema,
  ErrorCode,
  SetComboCandidatesSchema,
  UpdateComboSchema,
} from '@manifold/shared';
import { getDb } from '../../db/client.js';
import { combosRepo } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { getSnapshotManager } from '../../snapshot/index.js';

export async function adminComboRoutes(fastify: FastifyInstance) {
  // 1. GET /api/admin/combos
  fastify.get('/api/admin/combos', async (_request: FastifyRequest, reply: FastifyReply) => {
    const db = getDb();
    const all = await combosRepo.getAllWithCandidates(db);
    return await reply.status(200).send(all);
  });

  // 2. POST /api/admin/combos
  fastify.post('/api/admin/combos', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = CreateComboSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid combo payload',
        status: 400,
      });
    }

    const {
      name,
      description,
      enabled,
      strategy,
      strategyConfig,
      budget,
      policy,
      candidates,
    } = parseResult.data;
    const db = getDb();
    const id = parseResult.data.id || crypto.randomUUID();

    const { combo } = await combosRepo.upsertCombo(
      db,
      {
        id,
        name,
        description: description ?? null,
        enabled,
        strategy,
        strategyConfig: strategyConfig ?? null,
        budget: budget ?? null,
        schemaVersion: 1,
        policy,
      },
      candidates,
      {
        action: 'create_combo',
        actor: 'admin',
        targetType: 'combo',
        targetId: id,
        details: { name, candidateCount: candidates.length },
      },
    );

    await getSnapshotManager()?.refresh();

    return await reply.status(201).send(combo);
  });

  // 3. PATCH /api/admin/combos/:id
  fastify.patch(
    '/api/admin/combos/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const parseResult = UpdateComboSchema.safeParse(request.body);
      if (!parseResult.success) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: parseResult.error.errors[0]?.message ?? 'Invalid update payload',
          status: 400,
        });
      }

      const db = getDb();
      const existing = await combosRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Combo "${id}" not found`,
          status: 404,
        });
      }

      const updateData: Parameters<typeof combosRepo.update>[2] = {};
      const { name, description, enabled, strategy, strategyConfig, budget, policy } =
        parseResult.data;

      if (name !== undefined) updateData.name = name;
      if (description !== undefined) updateData.description = description;
      if (enabled !== undefined) updateData.enabled = enabled;
      if (strategy !== undefined) updateData.strategy = strategy;
      if (strategyConfig !== undefined) updateData.strategyConfig = strategyConfig;
      if (budget !== undefined) updateData.budget = budget;
      if (policy !== undefined) updateData.policy = policy;

      const { combo } = await combosRepo.update(db, id, updateData, {
        action: 'update_combo',
        actor: 'admin',
        targetType: 'combo',
        targetId: id,
        details: { name, enabled },
      });

      if (!combo) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Combo "${id}" not found`,
          status: 404,
        });
      }

      await getSnapshotManager()?.refresh();

      const refreshed = await combosRepo.getById(db, id);
      return await reply.status(200).send(refreshed);
    },
  );

  // 4. DELETE /api/admin/combos/:id
  fastify.delete(
    '/api/admin/combos/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const db = getDb();
      const existing = await combosRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Combo "${id}" not found`,
          status: 404,
        });
      }

      await combosRepo.delete(db, id, {
        action: 'delete_combo',
        actor: 'admin',
        targetType: 'combo',
        targetId: id,
        details: { name: existing.name },
      });

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({ status: 'ok', id });
    },
  );

  // 5. PUT /api/admin/combos/:id/candidates (atomic reorder / replacement)
  fastify.put(
    '/api/admin/combos/:id/candidates',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const parseResult = SetComboCandidatesSchema.safeParse(request.body);
      if (!parseResult.success) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: parseResult.error.errors[0]?.message ?? 'Invalid candidates payload',
          status: 400,
        });
      }

      const db = getDb();
      const existing = await combosRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Combo "${id}" not found`,
          status: 404,
        });
      }

      const { candidates } = parseResult.data;

      const { candidates: savedCandidates } = await combosRepo.setCandidates(db, id, candidates, {
        action: 'reorder_combo_candidates',
        actor: 'admin',
        targetType: 'combo',
        targetId: id,
        details: { candidateCount: candidates.length },
      });

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({
        status: 'ok',
        comboId: id,
        candidates: savedCandidates,
      });
    },
  );

  await Promise.resolve();
}
