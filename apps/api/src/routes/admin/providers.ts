import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { request as undiciRequest } from 'undici';
import {
  CreateProviderAccountSchema,
  ErrorCode,
  UpdateProviderAccountSchema,
} from '@manifold/shared';
import { getConfig } from '../../config/index.js';
import { decryptCredentials, encryptCredentials, parseKeyRing } from '../../crypto/encryption.js';
import { getDb } from '../../db/client.js';
import { accountsRepo, modelsRepo, type ProviderAccount } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { logger } from '../../observability/index.js';
import { getPreset, PRESETS } from '../../providers/presets.js';
import { getSnapshotManager } from '../../snapshot/index.js';

function sanitizeAccount(account: ProviderAccount) {
  return {
    id: account.id,
    provider: account.provider,
    label: account.label,
    priority: account.priority,
    enabled: account.enabled,
    status: account.status,
    lastCheckedAt: account.lastCheckedAt,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

export async function adminProviderRoutes(fastify: FastifyInstance) {
  // 1. GET /api/admin/provider-presets
  fastify.get(
    '/api/admin/provider-presets',
    async (_request: FastifyRequest, reply: FastifyReply) => {
      const presets = Object.values(PRESETS).map((p) => ({
        id: p.id,
        displayName: p.displayName,
        baseUrl: p.baseUrl,
        authHeader: p.authHeader,
        category: p.category ?? 'cloud',
        description: p.description,
        suggestedModels: p.suggestedModels,
        quirks: p.quirks,
        rateLimitScope: p.rateLimitScope ?? 'account',
        supports: p.supports,
        dataPolicyNote: p.dataPolicyNote,
        modelsDiscovery: p.modelsDiscovery,
        defaultModels: p.defaultModels,
      }));
      return await reply.status(200).send(presets);
    },
  );

  // 2. GET /api/admin/providers
  fastify.get('/api/admin/providers', async (_request: FastifyRequest, reply: FastifyReply) => {
    const db = getDb();
    const all = await accountsRepo.getAll(db);
    return await reply.status(200).send(all.map(sanitizeAccount));
  });

  // 3. POST /api/admin/providers
  fastify.post('/api/admin/providers', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = CreateProviderAccountSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid account payload',
        status: 400,
      });
    }

    const { provider, label, apiKey, priority, enabled } = parseResult.data;
    const config = getConfig();

    // Verify provider preset exists
    getPreset(provider);

    const accountId = parseResult.data.id || crypto.randomUUID();
    const keyring = parseKeyRing(config.ENC_KEYS);
    const keyVersion = config.ENC_CURRENT_VERSION;

    const credentialsEnc = encryptCredentials(apiKey, accountId, keyVersion, keyring);
    const db = getDb();

    const { account } = await accountsRepo.create(
      db,
      {
        id: accountId,
        provider,
        label,
        credentialsEnc,
        encKeyVersion: keyVersion,
        priority,
        enabled,
        status: 'active',
      },
      {
        action: 'create_provider_account',
        actor: 'admin',
        targetType: 'provider_account',
        targetId: accountId,
        details: { provider, label, priority, enabled },
      },
    );

    // Refresh in-memory snapshot immediately
    await getSnapshotManager()?.refresh();

    return await reply.status(201).send(sanitizeAccount(account));
  });

  // 4. PATCH /api/admin/providers/:id
  fastify.patch(
    '/api/admin/providers/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const parseResult = UpdateProviderAccountSchema.safeParse(request.body);
      if (!parseResult.success) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: parseResult.error.errors[0]?.message ?? 'Invalid update payload',
          status: 400,
        });
      }

      const db = getDb();
      const existing = await accountsRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Provider account "${id}" not found`,
          status: 404,
        });
      }

      const updateData: Parameters<typeof accountsRepo.update>[2] = {};
      const { label, apiKey, priority, enabled, status } = parseResult.data;

      if (label !== undefined) updateData.label = label;
      if (priority !== undefined) updateData.priority = priority;
      if (enabled !== undefined) updateData.enabled = enabled;
      if (status !== undefined) updateData.status = status;

      if (apiKey) {
        const config = getConfig();
        const keyring = parseKeyRing(config.ENC_KEYS);
        const keyVersion = config.ENC_CURRENT_VERSION;
        updateData.credentialsEnc = encryptCredentials(apiKey, id, keyVersion, keyring);
        updateData.encKeyVersion = keyVersion;
      }

      const { account } = await accountsRepo.update(db, id, updateData, {
        action: 'update_provider_account',
        actor: 'admin',
        targetType: 'provider_account',
        targetId: id,
        details: { label, priority, enabled, status, keyRotated: Boolean(apiKey) },
      });

      if (!account) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Provider account "${id}" not found`,
          status: 404,
        });
      }

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send(sanitizeAccount(account));
    },
  );

  // 5. DELETE /api/admin/providers/:id
  fastify.delete(
    '/api/admin/providers/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const db = getDb();
      const existing = await accountsRepo.getById(db, id);
      if (!existing) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Provider account "${id}" not found`,
          status: 404,
        });
      }

      await accountsRepo.delete(db, id, {
        action: 'delete_provider_account',
        actor: 'admin',
        targetType: 'provider_account',
        targetId: id,
        details: { provider: existing.provider, label: existing.label },
      });

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({ status: 'ok', id });
    },
  );

  // 6. POST /api/admin/providers/:id/test
  fastify.post(
    '/api/admin/providers/:id/test',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const db = getDb();
      const account = await accountsRepo.getById(db, id);
      if (!account) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Provider account "${id}" not found`,
          status: 404,
        });
      }

      const config = getConfig();
      const keyring = parseKeyRing(config.ENC_KEYS);
      const secret = decryptCredentials(
        account.credentialsEnc,
        account.id,
        account.encKeyVersion,
        keyring,
      );

      const preset = getPreset(account.provider);
      const rawApiKey = secret.unwrap();
      const targetUrl = `${preset.baseUrl.replace(/\/$/, '')}/models`;

      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (preset.authHeader === 'x-api-key') {
        headers['x-api-key'] = rawApiKey;
      } else {
        headers['Authorization'] = `Bearer ${rawApiKey}`;
      }

      const start = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, 5000);

      try {
        const response = await undiciRequest(targetUrl, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
        clearTimeout(timer);
        const latencyMs = Date.now() - start;

        if (response.statusCode >= 200 && response.statusCode < 300) {
          await accountsRepo.updateStatus(db, id, 'healthy', new Date());
          return await reply.status(200).send({
            status: 'healthy',
            statusCode: response.statusCode,
            latencyMs,
          });
        }

        let newStatus = 'unavailable';
        if (response.statusCode === 401 || response.statusCode === 403) {
          newStatus = 'auth_failed';
        } else if (response.statusCode === 429) {
          newStatus = 'rate_limited';
        }

        await accountsRepo.updateStatus(db, id, newStatus, new Date());
        return await reply.status(200).send({
          status: newStatus,
          statusCode: response.statusCode,
          latencyMs,
          error: `Provider returned HTTP ${response.statusCode}`,
        });
      } catch (err) {
        clearTimeout(timer);
        const latencyMs = Date.now() - start;
        logger.warn({ err, accountId: id }, 'Provider test connection failed');
        await accountsRepo.updateStatus(db, id, 'unavailable', new Date());
        return await reply.status(200).send({
          status: 'unavailable',
          latencyMs,
          error:
            (err as Error).name === 'AbortError' ? 'Connection timeout (5s)' : 'Connection failed',
        });
      }
    },
  );

  // 7. POST /api/admin/providers/:id/refresh-models
  fastify.post(
    '/api/admin/providers/:id/refresh-models',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const db = getDb();
      const account = await accountsRepo.getById(db, id);
      if (!account) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Provider account "${id}" not found`,
          status: 404,
        });
      }

      const config = getConfig();
      const keyring = parseKeyRing(config.ENC_KEYS);
      const secret = decryptCredentials(
        account.credentialsEnc,
        account.id,
        account.encKeyVersion,
        keyring,
      );

      const preset = getPreset(account.provider);
      const rawApiKey = secret.unwrap();
      const targetUrl = `${preset.baseUrl.replace(/\/$/, '')}/models`;

      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (preset.authHeader === 'x-api-key') {
        headers['x-api-key'] = rawApiKey;
      } else {
        headers['Authorization'] = `Bearer ${rawApiKey}`;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, 10000);

      try {
        const response = await undiciRequest(targetUrl, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (response.statusCode < 200 || response.statusCode >= 300) {
          throw new GatewayError({
            code: ErrorCode.INVALID_REQUEST,
            message: `Provider returned HTTP ${response.statusCode} while fetching models`,
            status: 400,
          });
        }

        const bodyText = await response.body.text();
        const parsed = JSON.parse(bodyText) as { data?: Array<{ id: string }> };
        const rawList = Array.isArray(parsed.data) ? parsed.data : [];

        const discoveredModels: string[] = [];
        for (const item of rawList) {
          if (!item.id || typeof item.id !== 'string') continue;
          const canonicalId = `${account.provider}/${item.id}`;
          await modelsRepo.upsert(
            db,
            {
              id: canonicalId,
              provider: account.provider,
              modelId: item.id,
              displayName: item.id,
              capabilities: { chat: true, stream: true, tools: null, vision: null },
              enabled: true,
              source: 'discovered',
            },
            {
              action: 'discover_model',
              actor: 'admin',
              targetType: 'model',
              targetId: canonicalId,
              details: { provider: account.provider, modelId: item.id },
            },
          );
          discoveredModels.push(canonicalId);
        }

        await getSnapshotManager()?.refresh();

        return await reply.status(200).send({
          status: 'ok',
          provider: account.provider,
          discoveredCount: discoveredModels.length,
          models: discoveredModels,
        });
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof GatewayError) throw err;
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: `Failed to refresh models: ${(err as Error).message}`,
          status: 400,
        });
      }
    },
  );

  await Promise.resolve();
}
