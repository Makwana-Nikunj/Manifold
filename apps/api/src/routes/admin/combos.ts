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
import { validateComboConfig } from '../../services/combo-validator.js';
import { estimateInputTokens } from '../../services/context-estimate.js';
import { defaultHealthState, resolveModelRoute } from '../../services/router.js';
import { getSnapshotManager } from '../../snapshot/index.js';
import type { ValidatedChatRequest } from '../v1/validation.js';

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

    const validation = validateComboConfig(
      {
        name,
        strategy,
        strategyConfig,
        budget,
        policy,
        candidates,
      },
      getSnapshotManager()?.getSnapshot(),
    );
    if (!validation.valid) {
      throw new GatewayError({
        code: ErrorCode.INVALID_COMBO,
        message: `Combo configuration is invalid: ${validation.errors.join('; ')}`,
        status: 400,
      });
    }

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
      const { name, description, enabled, strategy, strategyConfig, budget, policy, candidates } =
        parseResult.data;

      if (name !== undefined) updateData.name = name;
      if (description !== undefined) updateData.description = description;
      if (enabled !== undefined) updateData.enabled = enabled;
      if (strategy !== undefined) updateData.strategy = strategy;
      if (strategyConfig !== undefined) updateData.strategyConfig = strategyConfig;
      if (budget !== undefined) updateData.budget = budget;
      if (policy !== undefined) updateData.policy = policy;

      const candidatesToValidate = candidates ?? existing.candidates.map((c) => ({
        provider: c.provider,
        modelId: c.modelId,
        group: c.group,
        weight: c.weight,
        accountAllowlist: c.accountAllowlist,
      }));

      const validation = validateComboConfig(
        {
          name: name ?? existing.name,
          strategy: strategy ?? existing.strategy,
          strategyConfig: strategyConfig !== undefined ? strategyConfig : existing.strategyConfig,
          budget: budget !== undefined ? budget : existing.budget,
          policy: policy !== undefined ? policy : existing.policy,
          candidates: candidatesToValidate,
        },
        getSnapshotManager()?.getSnapshot(),
      );
      if (!validation.valid) {
        throw new GatewayError({
          code: ErrorCode.INVALID_COMBO,
          message: `Combo update invalid: ${validation.errors.join('; ')}`,
          status: 400,
        });
      }

      if (candidates !== undefined) {
        await combosRepo.setCandidates(db, id, candidates, {
          action: 'update_combo_candidates',
          actor: 'admin',
          targetType: 'combo',
          targetId: id,
          details: { candidateCount: candidates.length },
        });
      }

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

      const validation = validateComboConfig(
        {
          name: existing.name,
          strategy: existing.strategy,
          strategyConfig: existing.strategyConfig,
          budget: existing.budget,
          policy: existing.policy,
          candidates,
        },
        getSnapshotManager()?.getSnapshot(),
      );
      if (!validation.valid) {
        throw new GatewayError({
          code: ErrorCode.INVALID_COMBO,
          message: `Combo candidates invalid: ${validation.errors.join('; ')}`,
          status: 400,
        });
      }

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

  // 6. POST /api/admin/combos/validate — validate draft combo without saving (§6.11, Task 10.10)
  fastify.post('/api/admin/combos/validate', async (request: FastifyRequest, reply: FastifyReply) => {
    const snapshot = getSnapshotManager()?.getSnapshot();
    const result = validateComboConfig(
      request.body as Parameters<typeof validateComboConfig>[0],
      snapshot,
    );
    return await reply.status(200).send(result);
  });

  // 7. POST /api/admin/combos/:id/plan — explain endpoint (§6.11, Task 10.10)
  fastify.post(
    '/api/admin/combos/:id/plan',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const snapshot = getSnapshotManager()?.getSnapshot();
      if (!snapshot) {
        throw new GatewayError({
          code: ErrorCode.CONFIG_UNAVAILABLE,
          message: 'Gateway configuration is unavailable',
          status: 503,
        });
      }

      // Look up combo by ID or name
      let combo = Array.from(snapshot.combos.values()).find((c) => c.id === id || c.name === id);
      if (!combo) {
        const db = getDb();
        const fromDb = await combosRepo.getById(db, id);
        if (fromDb) {
          combo = snapshot.combos.get(fromDb.name);
        }
      }

      if (!combo) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Combo "${id}" not found`,
          status: 404,
        });
      }

      const body = (request.body || {}) as {
        messages?: unknown[];
        tools?: unknown[];
        task?: string;
        stream?: boolean;
        max_tokens?: number;
      };

      const sampleReq: ValidatedChatRequest = {
        model: `combo/${combo.name}`,
        messages: (Array.isArray(body.messages) && body.messages.length > 0
          ? body.messages
          : [{ role: 'user', content: 'Sample test prompt' }]) as ValidatedChatRequest['messages'],
        stream: Boolean(body.stream),
        tools: (Array.isArray(body.tools)
          ? body.tools
          : undefined) as ValidatedChatRequest['tools'],
        max_tokens: typeof body.max_tokens === 'number' ? body.max_tokens : undefined,
      };

      const now = Date.now();
      const plan = resolveModelRoute(
        sampleReq.model,
        snapshot,
        defaultHealthState,
        sampleReq,
        {
          now,
          taskHint: body.task,
        },
      );

      // Identify excluded candidates
      const excludedTargets: Array<{
        provider: string;
        modelId: string;
        reason: string;
      }> = [];

      for (const cand of combo.candidates) {
        const canonical = `${cand.provider}/${cand.modelId}`;
        const isIncluded = plan.candidates.some(
          (c) => c.provider === cand.provider && c.modelId === cand.modelId,
        );

        if (!isIncluded) {
          let reason = 'Filtered out by strategy ordering or group selection';
          const modelRecord = snapshot.models.get(canonical);
          if (sampleReq.tools && modelRecord?.capabilities.tools === false) {
            reason = 'Model does not support tools';
          } else if (sampleReq.stream && modelRecord?.capabilities.stream === false) {
            reason = 'Model does not support streaming';
          } else {
            const providerAccounts = Array.from(snapshot.accounts.values()).filter(
              (a) => a.provider === cand.provider && a.enabled,
            );
            if (providerAccounts.length === 0) {
              reason = 'No enabled provider accounts configured';
            } else if (
              providerAccounts.every((a) =>
                !defaultHealthState.isAvailable(a.id, now, cand.modelId),
              )
            ) {
              reason = 'All accounts for this model are currently in rate-limit cooldown';
            }
          }

          excludedTargets.push({
            provider: cand.provider,
            modelId: cand.modelId,
            reason,
          });
        }
      }

      return await reply.status(200).send({
        comboId: combo.id,
        comboName: combo.name,
        canonicalName: plan.canonicalName,
        strategy: plan.strategy ?? combo.strategy,
        estimatedInputTokens: estimateInputTokens(sampleReq),
        worstCaseUpstreamCalls: plan.candidates.length,
        orderedCandidates: plan.candidates.map((c) => ({
          provider: c.provider,
          modelId: c.modelId,
          accountId: c.account.id,
          accountLabel: c.account.label,
          group: c.group,
          weight: c.weight,
        })),
        excludedTargets,
      });
    },
  );

  await Promise.resolve();
}
