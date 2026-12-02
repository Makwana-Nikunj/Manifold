import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { request as undiciRequest } from 'undici';
import {
  BulkAccountsActionSchema,
  CategoryMetadata,
  CreateProviderAccountSchema,
  ErrorCode,
  OrderAccountsSchema,
  PlaygroundRequestSchema,
  ProviderSettingsSchema,
  UpdateProviderAccountSchema,
} from '@manifold/shared';
import { getConfig } from '../../config/index.js';
import { decryptCredentials, encryptCredentials, parseKeyRing } from '../../crypto/encryption.js';
import { getDb } from '../../db/client.js';
import {
  accountsRepo,
  modelsRepo,
  providerSettingsRepo,
  type ProviderAccount,
  type ProviderSetting,
} from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { logger } from '../../observability/index.js';
import { OpenAICompatAdapter } from '../../providers/openai-compat-adapter.js';
import { getPreset, PRESETS } from '../../providers/presets.js';
import { extractAccountApiKey } from '../../services/credentials/oauth-strategy.js';
import { defaultUsageBuffer } from '../../services/usage-buffer.js';
import { getSnapshotManager } from '../../snapshot/index.js';

function computeMaskedIdentity(apiKey?: string, label?: string): string {
  if (apiKey && apiKey.length > 8) {
    const prefix = apiKey.slice(0, 3);
    const suffix = apiKey.slice(-4);
    return `${prefix}••••${suffix}`;
  }
  if (apiKey && apiKey.length > 0) {
    return `••••${apiKey.slice(-2)}`;
  }
  return label ? `${label} (configured)` : 'configured';
}

type AccountMetadataView = Pick<
  ProviderAccount,
  | 'id'
  | 'provider'
  | 'label'
  | 'priority'
  | 'enabled'
  | 'status'
  | 'lastCheckedAt'
  | 'createdAt'
  | 'updatedAt'
> & {
  authType?: string;
  maskedIdentity?: string | null;
  oauthMeta?: Record<string, unknown> | null;
  lastTestAt?: Date | null;
  lastTestStatus?: string | null;
  lastErrorCategory?: string | null;
};

function sanitizeAccount(account: AccountMetadataView) {
  return {
    id: account.id,
    provider: account.provider,
    label: account.label,
    priority: account.priority,
    enabled: account.enabled,
    status: account.status,
    authType: account.authType ?? 'api_key',
    maskedIdentity: account.maskedIdentity ?? computeMaskedIdentity(undefined, account.label),
    oauthMeta: account.oauthMeta ?? null,
    lastCheckedAt: account.lastCheckedAt,
    lastTestAt: account.lastTestAt ?? null,
    lastTestStatus: account.lastTestStatus ?? null,
    lastErrorCategory: account.lastErrorCategory ?? null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

// Bounded in-memory test run registry (Rule R-49)
interface TestRunItem {
  id: string;
  provider: string;
  accountId: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'cancelled';
  statusCode?: number;
  latencyMs?: number;
  error?: string;
}

interface TestRunState {
  id: string;
  category?: string;
  status: 'running' | 'completed' | 'cancelled';
  total: number;
  completed: number;
  results: Record<string, TestRunItem>;
  startedAt: number;
  abortController: AbortController;
}

const activeTestRuns = new Map<string, TestRunState>();

export async function adminProviderRoutes(fastify: FastifyInstance) {
  const adapter = new OpenAICompatAdapter();

  // 1. GET /api/admin/provider-presets (cacheable, §8, §4.5)
  fastify.get(
    '/api/admin/provider-presets',
    async (_request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'public, max-age=300');
      const isProd = getConfig().APP_ENV === 'prod' || process.env['NODE_ENV'] === 'production';
      const presets = Object.values(PRESETS)
        .filter((p) => !isProd || (!p.id.startsWith('fake-') && p.id !== 'mock'))
        .map((p) => ({
        id: p.id,
        displayName: p.displayName,
        name: p.displayName,
        icon: p.icon,
        category: p.category,
        authType: p.authType,
        readiness: p.readiness ?? 'ready',
        credentialFields: p.credentialFields,
        baseUrl: p.baseUrl,
        authHeader: p.authHeader,
        endpoints: p.endpoints,
        tags: p.tags,
        notices: p.notices,
        docsUrl: p.docsUrl,
        description: p.description,
        rateLimitScope: p.rateLimitScope,
        supports: p.supports,
        discovery: p.discovery,
        modelsDiscovery: p.discovery?.modelsEndpoint ?? true,
        dataPolicyNote: p.dataPolicyNote,
        suggestedModels: p.suggestedModels,
        defaultModels: p.defaultModels,
        quirks: p.quirks,
      }));
      return await reply.status(200).send(presets);
    },
  );

  // 2. GET /api/admin/providers/summary (one call for entire providers page, §8, §4.5)
  fastify.get(
    '/api/admin/providers/summary',
    async (_request: FastifyRequest, reply: FastifyReply) => {
      const snapshot = getSnapshotManager()?.getSnapshot();
      let allAccounts: AccountMetadataView[];
      let allSettings: ProviderSetting[];

      if (snapshot?.providerSettings) {
        allAccounts = Array.from(snapshot.accounts.values());
        allSettings = Array.from(snapshot.providerSettings.values());
      } else {
        const db = getDb();
        [allAccounts, allSettings] = await Promise.all([
          accountsRepo.getAll(db),
          providerSettingsRepo.getAll(db),
        ]);
      }

      const settingsMap = new Map(allSettings.map((s) => [s.provider, s]));

      const accountsByPreset = new Map<string, AccountMetadataView[]>();
      for (const acc of allAccounts) {
        const list = accountsByPreset.get(acc.provider) ?? [];
        list.push(acc);
        accountsByPreset.set(acc.provider, list);
      }

      const presetList = Object.values(PRESETS);

      const categoryCounts: Record<string, { total: number; configured: number }> = {
        api_key: { total: 0, configured: 0 },
        oauth: { total: 0, configured: 0 },
        cloud: { total: 0, configured: 0 },
        compatible: { total: 0, configured: 0 },
        local: { total: 0, configured: 0 },
      };

      const tagCounts: Record<string, { total: number; configured: number }> = {
        free_tier: { total: 0, configured: 0 },
      };

      let configuredCount = 0;

      const providerSummaries = presetList.map((preset) => {
        const accs = accountsByPreset.get(preset.id) ?? [];
        const connCount = accs.length;
        const enabledAccs = accs.filter((a) => a.enabled);
        const enabledCount = enabledAccs.length;
        const isConfigured = enabledCount > 0;

        if (isConfigured) {
          configuredCount++;
        }

        // Aggregate category counts
        const cat = preset.category;
        if (!categoryCounts[cat]) {
          categoryCounts[cat] = { total: 0, configured: 0 };
        }
        categoryCounts[cat]!.total++;
        if (isConfigured) {
          categoryCounts[cat]!.configured++;
        }

        // Aggregate tag counts
        for (const tag of preset.tags) {
          if (!tagCounts[tag]) {
            tagCounts[tag] = { total: 0, configured: 0 };
          }
          tagCounts[tag]!.total++;
          if (isConfigured) {
            tagCounts[tag]!.configured++;
          }
        }

        // Determine aggregate status (§3, §4.3)
        let aggregateStatus: string = 'not_configured';
        if (connCount === 0) {
          aggregateStatus = 'not_configured';
        } else if (enabledCount === 0) {
          aggregateStatus = 'disabled';
        } else if (accs.some((a) => a.status === 'needs_reauth')) {
          aggregateStatus = 'needs_reauth';
        } else if (accs.some((a) => a.status === 'rate_limited')) {
          aggregateStatus = 'rate_limited';
        } else if (accs.some((a) => a.status === 'quota_exhausted')) {
          aggregateStatus = 'quota_exhausted';
        } else if (accs.some((a) => a.status === 'auth_failed' || a.status === 'error')) {
          aggregateStatus = 'error';
        } else if (accs.some((a) => a.status === 'healthy' || a.status === 'active')) {
          aggregateStatus = 'connected';
        } else {
          aggregateStatus = 'connected';
        }

        // Find most recent test timestamp and status
        const latestTested = [...accs].sort((a, b) => {
          const tA = (a.lastTestAt ?? a.lastCheckedAt)?.getTime() ?? 0;
          const tB = (b.lastTestAt ?? b.lastCheckedAt)?.getTime() ?? 0;
          return tB - tA;
        })[0];

        const settings = settingsMap.get(preset.id);

        return {
          id: preset.id,
          name: preset.displayName,
          displayName: preset.displayName,
          icon: preset.icon,
          category: preset.category,
          authType: preset.authType,
          readiness: preset.readiness ?? 'ready',
          endpoints: preset.endpoints,
          tags: preset.tags,
          notices: preset.notices,
          docsUrl: preset.docsUrl,
          description: preset.description,
          rateLimitScope: preset.rateLimitScope,
          supports: preset.supports,
          discovery: preset.discovery,
          connectionCount: connCount,
          enabledConnectionCount: enabledCount,
          enabled: isConfigured,
          status: aggregateStatus,
          lastTestAt: latestTested?.lastTestAt ?? latestTested?.lastCheckedAt ?? null,
          lastTestStatus: latestTested?.lastTestStatus ?? latestTested?.status ?? null,
          lastErrorCategory: latestTested?.lastErrorCategory ?? null,
          settings: settings
            ? {
                autoFetchModels: settings.autoFetchModels,
                autoSyncModels: settings.autoSyncModels,
                autoHideFailedModels: settings.autoHideFailedModels,
                noticeAck: settings.noticeAck,
              }
            : null,
        };
      });

      return await reply.status(200).send({
        providers: providerSummaries,
        categories: CategoryMetadata,
        stats: {
          totalPresets: presetList.length,
          configuredPresets: configuredCount,
          categoryCounts,
          tagCounts,
        },
      });
    },
  );

  // 3. GET /api/admin/providers
  fastify.get('/api/admin/providers', async (_request: FastifyRequest, reply: FastifyReply) => {
    const snapshot = getSnapshotManager()?.getSnapshot();
    if (snapshot) {
      return await reply.status(200).send(Array.from(snapshot.accounts.values()).map(sanitizeAccount));
    }
    const db = getDb();
    const all = await accountsRepo.getAll(db);
    return await reply.status(200).send(all.map(sanitizeAccount));
  });

  // 4. POST /api/admin/providers
  fastify.post('/api/admin/providers', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = CreateProviderAccountSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid account payload',
        status: 400,
      });
    }

    const { provider, label, apiKey, authType, priority, enabled } = parseResult.data;
    const config = getConfig();

    // Verify provider preset exists
    const preset = getPreset(provider);

    if (preset.readiness === 'terms_blocked') {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `Provider preset "${provider}" is terms_blocked and cannot be enabled (Rule R-68).`,
        status: 400,
      });
    }

    const accountId = parseResult.data.id || crypto.randomUUID();
    const keyring = parseKeyRing(config.ENC_KEYS);
    const keyVersion = config.ENC_CURRENT_VERSION;

    // Use provided key or placeholder for keyless providers
    const secretKey = apiKey ?? (preset.authType === 'none' ? 'none' : '');
    const credentialsEnc = encryptCredentials(secretKey, accountId, keyVersion, keyring);
    const maskedIdentity = computeMaskedIdentity(apiKey, label);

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
        authType: authType ?? preset.authType ?? 'api_key',
        maskedIdentity,
      },
      {
        action: 'create_provider_account',
        actor: 'admin',
        targetType: 'provider_account',
        targetId: accountId,
        details: { provider, label, priority, enabled },
      },
    );

    await getSnapshotManager()?.refresh();

    return await reply.status(201).send(sanitizeAccount(account));
  });

  // 5. PATCH /api/admin/providers/:id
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
      const { label, apiKey, priority, enabled, status, maskedIdentity } = parseResult.data;

      if (label !== undefined) updateData.label = label;
      if (priority !== undefined) updateData.priority = priority;
      if (enabled !== undefined) updateData.enabled = enabled;
      if (status !== undefined) updateData.status = status;
      if (maskedIdentity !== undefined) updateData.maskedIdentity = maskedIdentity;

      if (apiKey) {
        const config = getConfig();
        const keyring = parseKeyRing(config.ENC_KEYS);
        const keyVersion = config.ENC_CURRENT_VERSION;
        updateData.credentialsEnc = encryptCredentials(apiKey, id, keyVersion, keyring);
        updateData.encKeyVersion = keyVersion;
        updateData.maskedIdentity = computeMaskedIdentity(apiKey, label ?? existing.label);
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

  // 6. DELETE /api/admin/providers/:id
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

      let revoked = true;
      if (existing.authType?.startsWith('oauth2_')) {
        try {
          const { getOAuthCoordinator } = await import('../../services/oauth/index.js');
          const { parseOAuthCredentials } = await import('../../services/credentials/oauth-strategy.js');
          const coordinator = getOAuthCoordinator();
          const driver = coordinator.getDriver(existing.provider);
          if (driver.revoke) {
            const keyring = parseKeyRing(getConfig().ENC_KEYS);
            const secret = decryptCredentials(
              existing.credentialsEnc,
              existing.id,
              existing.encKeyVersion,
              keyring,
            );
            const tokens = parseOAuthCredentials(secret.unwrap());
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 5000);
            try {
              await driver.revoke({ tokens, signal: controller.signal });
            } finally {
              clearTimeout(timeout);
            }
          }
        } catch (err: unknown) {
          revoked = false;
          logger.warn({ id, err: (err as Error).message }, 'Best-effort OAuth revocation failed during account deletion');
        }
      }

      await accountsRepo.delete(db, id, {
        action: 'delete_provider_account',
        actor: 'admin',
        targetType: 'provider_account',
        targetId: id,
        details: { provider: existing.provider, label: existing.label, revoked },
      });

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({ status: 'ok', id, revoked });
    },
  );

  fastify.delete(
    '/api/admin/accounts/:id',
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

      let revoked = true;
      if (existing.authType?.startsWith('oauth2_')) {
        try {
          const { getOAuthCoordinator } = await import('../../services/oauth/index.js');
          const { parseOAuthCredentials } = await import('../../services/credentials/oauth-strategy.js');
          const coordinator = getOAuthCoordinator();
          const driver = coordinator.getDriver(existing.provider);
          if (driver.revoke) {
            const keyring = parseKeyRing(getConfig().ENC_KEYS);
            const secret = decryptCredentials(
              existing.credentialsEnc,
              existing.id,
              existing.encKeyVersion,
              keyring,
            );
            const tokens = parseOAuthCredentials(secret.unwrap());
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 5000);
            try {
              await driver.revoke({ tokens, signal: controller.signal });
            } finally {
              clearTimeout(timeout);
            }
          }
        } catch (err: unknown) {
          revoked = false;
          logger.warn({ id, err: (err as Error).message }, 'Best-effort OAuth revocation failed during account deletion');
        }
      }

      await accountsRepo.delete(db, id, {
        action: 'delete_provider_account',
        actor: 'admin',
        targetType: 'provider_account',
        targetId: id,
        details: { provider: existing.provider, label: existing.label, revoked },
      });

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({ status: 'ok', id, revoked });
    },
  );

  // 7. PUT /api/admin/providers/:preset/accounts/order (Atomic reorder, §8, §5.2)
  fastify.put(
    '/api/admin/providers/:preset/accounts/order',
    async (request: FastifyRequest<{ Params: { preset: string } }>, reply: FastifyReply) => {
      const { preset } = request.params;
      const parseResult = OrderAccountsSchema.safeParse(request.body);
      if (!parseResult.success) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: parseResult.error.errors[0]?.message ?? 'Invalid reorder payload',
          status: 400,
        });
      }

      const db = getDb();
      const { accounts } = await accountsRepo.reorder(
        db,
        preset,
        parseResult.data.accountIds,
        {
          action: 'reorder_provider_accounts',
          actor: 'admin',
          targetType: 'provider_account',
          targetId: preset,
          details: { preset, orderedIds: parseResult.data.accountIds },
        },
      );

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send(accounts.map(sanitizeAccount));
    },
  );

  // 8. POST /api/admin/accounts/bulk (Bulk actions, §8, §5.2)
  fastify.post(
    '/api/admin/accounts/bulk',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parseResult = BulkAccountsActionSchema.safeParse(request.body);
      if (!parseResult.success) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: parseResult.error.errors[0]?.message ?? 'Invalid bulk action payload',
          status: 400,
        });
      }

      const { action, accountIds } = parseResult.data;
      const db = getDb();

      let affectedCount = 0;

      for (const id of accountIds) {
        const existing = await accountsRepo.getById(db, id);
        if (!existing) continue;

        if (action === 'enable') {
          await accountsRepo.update(db, id, { enabled: true }, {
            action: 'bulk_enable_account',
            actor: 'admin',
            targetType: 'provider_account',
            targetId: id,
          });
          affectedCount++;
        } else if (action === 'disable') {
          await accountsRepo.update(db, id, { enabled: false }, {
            action: 'bulk_disable_account',
            actor: 'admin',
            targetType: 'provider_account',
            targetId: id,
          });
          affectedCount++;
        } else if (action === 'delete') {
          await accountsRepo.delete(db, id, {
            action: 'bulk_delete_account',
            actor: 'admin',
            targetType: 'provider_account',
            targetId: id,
          });
          affectedCount++;
        }
      }

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({
        status: 'ok',
        action,
        affectedCount,
      });
    },
  );

  // 9. POST /api/admin/providers/:id/test (Single connection retest, §8, §4.7)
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
      const rawApiKey = extractAccountApiKey(secret.unwrap());
      const targetUrl = `${preset.baseUrl.replace(/\/$/, '')}/models`;

      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (preset.authHeader === 'x-api-key') {
        headers['x-api-key'] = rawApiKey;
      } else if (preset.authHeader !== 'none') {
        headers['Authorization'] = `Bearer ${rawApiKey}`;
      }

      const start = Date.now();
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
        const latencyMs = Date.now() - start;

        if (response.statusCode >= 200 && response.statusCode < 300) {
          const checkedAt = new Date();
          await accountsRepo.updateStatus(db, id, 'healthy', checkedAt, {
            lastTestAt: checkedAt,
            lastTestStatus: 'healthy',
            lastErrorCategory: undefined,
          });
          getSnapshotManager()?.patchAccountTestStatus(id, 'healthy', checkedAt, {
            lastTestAt: checkedAt,
            lastTestStatus: 'healthy',
            lastErrorCategory: null,
          });
          defaultUsageBuffer.push({
            id: crypto.randomUUID(),
            ts: new Date(),
            requestId: (request.id as string) || crypto.randomUUID(),
            keyId: null,
            requested: `${account.provider}/test-connection`,
            selectedProvider: account.provider,
            selectedModel: 'models',
            accountId: id,
            status: response.statusCode,
            errorCategory: null,
            latencyMs,
            ttftMs: null,
            tokensIn: null,
            tokensOut: null,
            attempts: [
              {
                provider: account.provider,
                model: 'models',
                accountId: id,
                status: response.statusCode,
                latencyMs,
              },
            ],
            fallbackCount: 0,
            comboId: null,
            strategy: null,
            upstreamCalls: 1,
            costAmount: null,
            costCurrency: 'USD',
            costBasis: 'unknown',
            costCharge: null,
          });

          return await reply.status(200).send({
            status: 'healthy',
            statusCode: response.statusCode,
            latencyMs,
          });
        }

        const bodyText = await response.body.text();
        const classified = adapter.classifyError(
          new Error(`HTTP ${response.statusCode}: ${bodyText}`),
          response.statusCode,
          bodyText,
        );

        let newStatus = 'unavailable';
        if (classified.category === 'auth_failed') {
          newStatus = 'auth_failed';
        } else if (classified.category === 'rate_limited') {
          newStatus = 'rate_limited';
        } else if (classified.category === 'quota_exhausted') {
          newStatus = 'quota_exhausted';
        } else if (classified.category === 'needs_reauth') {
          newStatus = 'needs_reauth';
        }

        const checkedAt = new Date();
        await accountsRepo.updateStatus(db, id, newStatus, checkedAt, {
          lastTestAt: checkedAt,
          lastTestStatus: newStatus,
          lastErrorCategory: classified.category,
        });
        getSnapshotManager()?.patchAccountTestStatus(id, newStatus, checkedAt, {
          lastTestAt: checkedAt,
          lastTestStatus: newStatus,
          lastErrorCategory: classified.category,
        });

        defaultUsageBuffer.push({
          id: crypto.randomUUID(),
          ts: new Date(),
          requestId: (request.id as string) || crypto.randomUUID(),
          keyId: null,
          requested: `${account.provider}/test-connection`,
          selectedProvider: account.provider,
          selectedModel: 'models',
          accountId: id,
          status: response.statusCode,
          errorCategory: classified.category,
          latencyMs,
          ttftMs: null,
          tokensIn: null,
          tokensOut: null,
          attempts: [
            {
              provider: account.provider,
              model: 'models',
              accountId: id,
              status: response.statusCode,
              latencyMs,
              error: `Provider returned HTTP ${response.statusCode}: ${classified.category}`,
            },
          ],
          fallbackCount: 0,
          comboId: null,
          strategy: null,
          upstreamCalls: 1,
          costAmount: null,
          costCurrency: 'USD',
          costBasis: 'unknown',
          costCharge: null,
        });

        return await reply.status(200).send({
          status: newStatus,
          statusCode: response.statusCode,
          latencyMs,
          error: `Provider returned HTTP ${response.statusCode}: ${classified.category}`,
        });
      } catch (err) {
        clearTimeout(timer);
        const latencyMs = Date.now() - start;
        logger.warn({ err, accountId: id }, 'Provider test connection failed');
        const checkedAt = new Date();
        await accountsRepo.updateStatus(db, id, 'unavailable', checkedAt, {
          lastTestAt: checkedAt,
          lastTestStatus: 'unavailable',
          lastErrorCategory: 'timeout',
        });
        getSnapshotManager()?.patchAccountTestStatus(id, 'unavailable', checkedAt, {
          lastTestAt: checkedAt,
          lastTestStatus: 'unavailable',
          lastErrorCategory: 'timeout',
        });
        return await reply.status(200).send({
          status: 'unavailable',
          latencyMs,
          error:
            (err as Error).name === 'AbortError' ? 'Connection timeout (10s)' : 'Connection failed',
        });
      }
    },
  );

  // 10. POST /api/admin/providers/test-all (Bounded Test All, §8, §4.7, Rule R-49)
  fastify.post(
    '/api/admin/providers/test-all',
    async (
      request: FastifyRequest<{
        Body?: { category?: string; providerIds?: string[] };
      }>,
      reply: FastifyReply,
    ) => {
      const db = getDb();
      const allAccounts = await accountsRepo.getAll(db);

      const category = request.body?.category;
      const providerIds = request.body?.providerIds;

      // Filter accounts to test
      const targets = allAccounts.filter((acc) => {
        if (!acc.enabled) return false;
        if (providerIds && !providerIds.includes(acc.provider)) return false;
        if (category) {
          const p = PRESETS[acc.provider];
          if (!p || p.category !== category) return false;
        }
        return true;
      });

      const runId = crypto.randomUUID();
      const abortController = new AbortController();

      const runState: TestRunState = {
        id: runId,
        category,
        status: 'running',
        total: targets.length,
        completed: 0,
        results: {},
        startedAt: Date.now(),
        abortController,
      };

      for (const t of targets) {
        runState.results[t.id] = {
          id: t.id,
          provider: t.provider,
          accountId: t.id,
          status: 'pending',
        };
      }

      activeTestRuns.set(runId, runState);

      // Execute in background with bounded concurrency (3) (Rule R-49)
      const CONCURRENCY_LIMIT = 3;
      void (async () => {
        const queue = [...targets];
        const workers = Array.from({ length: Math.min(CONCURRENCY_LIMIT, queue.length) }, async () => {
          while (queue.length > 0 && !abortController.signal.aborted) {
            const acc = queue.shift();
            if (!acc) break;

            const item = runState.results[acc.id];
            if (item) item.status = 'running';

            const start = Date.now();
            try {
              const config = getConfig();
              const keyring = parseKeyRing(config.ENC_KEYS);
              const secret = decryptCredentials(
                acc.credentialsEnc,
                acc.id,
                acc.encKeyVersion,
                keyring,
              );
              const preset = getPreset(acc.provider);
              const rawApiKey = extractAccountApiKey(secret.unwrap());
              const targetUrl = `${preset.baseUrl.replace(/\/$/, '')}/models`;

              const headers: Record<string, string> = { Accept: 'application/json' };
              if (preset.authHeader === 'x-api-key') {
                headers['x-api-key'] = rawApiKey;
              } else if (preset.authHeader !== 'none') {
                headers['Authorization'] = `Bearer ${rawApiKey}`;
              }

              const res = await undiciRequest(targetUrl, {
                method: 'GET',
                headers,
                signal: AbortSignal.timeout(10000),
              });
              const latencyMs = Date.now() - start;

              const isSuccess = res.statusCode >= 200 && res.statusCode < 300;
              const newStatus = isSuccess ? 'healthy' : res.statusCode === 401 ? 'auth_failed' : 'unavailable';

              const checkedAt = new Date();
              await accountsRepo.updateStatus(db, acc.id, newStatus, checkedAt, {
                lastTestAt: checkedAt,
                lastTestStatus: newStatus,
              });
              getSnapshotManager()?.patchAccountTestStatus(acc.id, newStatus, checkedAt, {
                lastTestAt: checkedAt,
                lastTestStatus: newStatus,
              });

              if (item) {
                item.status = isSuccess ? 'success' : 'failed';
                item.statusCode = res.statusCode;
                item.latencyMs = latencyMs;
              }
            } catch (err: unknown) {
              const latencyMs = Date.now() - start;
              if (item) {
                item.status = 'failed';
                item.latencyMs = latencyMs;
                item.error = (err as Error).message;
              }
            } finally {
              runState.completed++;
            }
          }
        });

        await Promise.all(workers);
        runState.status = abortController.signal.aborted ? 'cancelled' : 'completed';
      })();

      return await reply.status(202).send({
        runId,
        total: targets.length,
        status: 'running',
      });
    },
  );

  // 11. GET /api/admin/providers/test-runs/:id
  fastify.get(
    '/api/admin/providers/test-runs/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const run = activeTestRuns.get(id);
      if (!run) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Test run "${id}" not found`,
          status: 404,
        });
      }

      return await reply.status(200).send({
        id: run.id,
        status: run.status,
        total: run.total,
        completed: run.completed,
        results: run.results,
        startedAt: run.startedAt,
      });
    },
  );

  // 12. DELETE /api/admin/providers/test-runs/:id (Cancel test run, §8, §4.7)
  fastify.delete(
    '/api/admin/providers/test-runs/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const run = activeTestRuns.get(id);
      if (!run) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Test run "${id}" not found`,
          status: 404,
        });
      }

      run.abortController.abort();
      run.status = 'cancelled';

      return await reply.status(200).send({
        status: 'cancelled',
        id,
      });
    },
  );

  // 13. GET & PATCH /api/admin/providers/:preset/settings (§8, §7)
  fastify.get(
    '/api/admin/providers/:preset/settings',
    async (request: FastifyRequest<{ Params: { preset: string } }>, reply: FastifyReply) => {
      const { preset } = request.params;
      const snapshot = getSnapshotManager()?.getSnapshot();
      const setting = snapshot?.providerSettings
        ? (snapshot.providerSettings.get(preset) ?? null)
        : await providerSettingsRepo.get(getDb(), preset);
      return await reply.status(200).send(
        setting ?? {
          provider: preset,
          autoFetchModels: false,
          autoSyncModels: false,
          autoHideFailedModels: false,
          noticeAck: null,
        },
      );
    },
  );

  fastify.patch(
    '/api/admin/providers/:preset/settings',
    async (request: FastifyRequest<{ Params: { preset: string } }>, reply: FastifyReply) => {
      const { preset } = request.params;
      const parseResult = ProviderSettingsSchema.safeParse(request.body);
      if (!parseResult.success) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: parseResult.error.errors[0]?.message ?? 'Invalid settings payload',
          status: 400,
        });
      }

      const db = getDb();
      const { setting } = await providerSettingsRepo.upsert(db, preset, parseResult.data, {
        action: 'update_provider_settings',
        actor: 'admin',
        targetType: 'provider_settings',
        targetId: preset,
        details: parseResult.data,
      });

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send(setting);
    },
  );

  // 14. POST /api/admin/providers/:id/refresh-models (Legacy & import preview, §8, §5.3)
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
      const rawApiKey = extractAccountApiKey(secret.unwrap());
      const targetUrl = `${preset.baseUrl.replace(/\/$/, '')}/models`;

      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (preset.authHeader === 'x-api-key') {
        headers['x-api-key'] = rawApiKey;
      } else if (preset.authHeader !== 'none') {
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
              visible: true,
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

  // 15. POST /api/admin/providers/:preset/models/import (Diff preview and apply, §8, §5.3)
  fastify.post(
    '/api/admin/providers/:preset/models/import',
    async (
      request: FastifyRequest<{
        Params: { preset: string };
        Body?: { apply?: boolean; selectedModels?: string[] };
      }>,
      reply: FastifyReply,
    ) => {
      const { preset: presetId } = request.params;
      const preset = getPreset(presetId);
      const db = getDb();

      // Find an enabled account for this preset
      const allAccounts = await accountsRepo.getAll(db);
      const account = allAccounts.find((a) => a.provider === presetId && a.enabled);
      if (!account) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: `No active enabled connection found for preset "${presetId}" to discover models`,
          status: 400,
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

      const targetUrl = `${preset.baseUrl.replace(/\/$/, '')}/models`;
      const rawApiKey = extractAccountApiKey(secret.unwrap());
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (preset.authHeader === 'x-api-key') {
        headers['x-api-key'] = rawApiKey;
      } else if (preset.authHeader !== 'none') {
        headers['Authorization'] = `Bearer ${rawApiKey}`;
      }

      const response = await undiciRequest(targetUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(10000),
      });

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: `Provider returned HTTP ${response.statusCode} when listing models`,
          status: 400,
        });
      }

      const bodyText = await response.body.text();
      const parsed = JSON.parse(bodyText) as { data?: Array<{ id: string }> };
      const remoteList = Array.isArray(parsed.data)
        ? parsed.data.map((m) => m.id).filter(Boolean)
        : [];

      // Existing DB models for this provider
      const existingDbModels = (await modelsRepo.getAll(db)).filter((m) => m.provider === presetId);
      const existingIds = new Set(existingDbModels.map((m) => m.modelId));

      const newModels = remoteList.filter((id) => !existingIds.has(id));
      const existingMatches = remoteList.filter((id) => existingIds.has(id));
      const remoteSet = new Set(remoteList);
      const missingLocally = existingDbModels
        .filter((m) => !remoteSet.has(m.modelId))
        .map((m) => m.modelId);

      const apply = request.body?.apply === true;
      if (apply) {
        const toAdd = request.body?.selectedModels ?? newModels;
        for (const modelId of toAdd) {
          const canonicalId = `${presetId}/${modelId}`;
          await modelsRepo.upsert(
            db,
            {
              id: canonicalId,
              provider: presetId,
              modelId,
              displayName: modelId,
              capabilities: { chat: true, stream: true, tools: null, vision: null },
              enabled: true,
              visible: true,
              source: 'discovered',
            },
            {
              action: 'import_model',
              actor: 'admin',
              targetType: 'model',
              targetId: canonicalId,
              details: { provider: presetId, modelId },
            },
          );
        }
        await getSnapshotManager()?.refresh();
      }

      return await reply.status(200).send({
        previewOnly: !apply,
        provider: presetId,
        discoveredTotal: remoteList.length,
        newModels,
        existingModels: existingMatches,
        missingFromRemote: missingLocally,
        applied: apply,
      });
    },
  );

  // 16. POST /api/admin/playground (Server-side routing path, §8, §5.5, Rule R-50)
  fastify.post('/api/admin/playground', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = PlaygroundRequestSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid playground request payload',
        status: 400,
      });
    }

    const { provider, modelId, messages, stream, max_tokens, temperature } = parseResult.data;
    const snapshotManager = getSnapshotManager();
    const snapshot = snapshotManager?.getSnapshot();
    if (!snapshot) {
      throw new GatewayError({
        code: ErrorCode.CONFIG_UNAVAILABLE,
        message: 'Gateway configuration unavailable',
        status: 503,
      });
    }

    // Verify preset exists
    const preset = getPreset(provider);

    // Find enabled account for this provider
    const account = Array.from(snapshot.accounts.values()).find(
      (a) => a.provider === provider && a.enabled,
    );
    if (!account) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `No active connection configured for provider "${provider}"`,
        status: 400,
      });
    }

    const abortController = new AbortController();
    request.raw.on('close', () => {
      abortController.abort();
    });

    const callCtx = {
      accountId: account.id,
      apiKey: account.credentials,
      baseUrl: preset.baseUrl,
      signal: abortController.signal,
      attemptTimeoutMs: 30000,
      stream,
      clientRequestedUsage: true,
      modelId,
    };

    const chatReq = {
      model: modelId,
      messages: messages as any,
      max_tokens: max_tokens ?? 1024,
      temperature: temperature ?? 0.7,
      stream,
    };

    const start = Date.now();
    try {
      const result = await adapter.chat(chatReq as any, preset, callCtx);
      const latencyMs = Date.now() - start;

      reply.header('x-gateway-provider', result.servingProvider);
      reply.header('x-gateway-model', result.servingModel);
      reply.header('x-gateway-attempts', '1');
      reply.header('x-gateway-latency-ms', String(latencyMs));

      if (result.type === 'stream') {
        reply.header('Content-Type', 'text/event-stream');
        reply.header('Cache-Control', 'no-cache');
        reply.header('Connection', 'keep-alive');
        for await (const chunk of result.bodyStream) {
          reply.raw.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk));
        }
        reply.raw.end();

        defaultUsageBuffer.push({
          id: crypto.randomUUID(),
          ts: new Date(),
          requestId: (request.id as string) || crypto.randomUUID(),
          keyId: null,
          requested: `${provider}/${modelId}`,
          selectedProvider: result.servingProvider,
          selectedModel: result.servingModel,
          accountId: account.id,
          status: 200,
          errorCategory: null,
          latencyMs,
          ttftMs: null,
          tokensIn: null,
          tokensOut: null,
          attempts: [
            {
              provider: result.servingProvider,
              model: result.servingModel,
              accountId: account.id,
              status: 200,
              latencyMs,
            },
          ],
          fallbackCount: 0,
          comboId: null,
          strategy: null,
          upstreamCalls: 1,
          costAmount: null,
          costCurrency: 'USD',
          costBasis: 'unknown',
          costCharge: null,
        });

        return;
      }

      const usage = (result.data as any)?.usage;
      const tokensIn = typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : null;
      const tokensOut = typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : null;

      defaultUsageBuffer.push({
        id: crypto.randomUUID(),
        ts: new Date(),
        requestId: (request.id as string) || crypto.randomUUID(),
        keyId: null,
        requested: `${provider}/${modelId}`,
        selectedProvider: result.servingProvider,
        selectedModel: result.servingModel,
        accountId: account.id,
        status: 200,
        errorCategory: null,
        latencyMs,
        ttftMs: null,
        tokensIn,
        tokensOut,
        attempts: [
          {
            provider: result.servingProvider,
            model: result.servingModel,
            accountId: account.id,
            status: 200,
            latencyMs,
          },
        ],
        fallbackCount: 0,
        comboId: null,
        strategy: null,
        upstreamCalls: 1,
        costAmount: null,
        costCurrency: 'USD',
        costBasis: 'unknown',
        costCharge: null,
      });

      return await reply.status(200).send(result.data);
    } catch (err) {
      const latencyMs = Date.now() - start;
      const classified = adapter.classifyError(err);

      defaultUsageBuffer.push({
        id: crypto.randomUUID(),
        ts: new Date(),
        requestId: (request.id as string) || crypto.randomUUID(),
        keyId: null,
        requested: `${provider}/${modelId}`,
        selectedProvider: provider,
        selectedModel: modelId,
        accountId: account.id,
        status: classified.statusCode ?? 502,
        errorCategory: classified.category,
        latencyMs,
        ttftMs: null,
        tokensIn: null,
        tokensOut: null,
        attempts: [
          {
            provider,
            model: modelId,
            accountId: account.id,
            status: classified.statusCode ?? 502,
            latencyMs,
            error: classified.message,
          },
        ],
        fallbackCount: 0,
        comboId: null,
        strategy: null,
        upstreamCalls: 1,
        costAmount: null,
        costCurrency: 'USD',
        costBasis: 'unknown',
        costCharge: null,
      });

      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `Playground inference failed (${classified.category}): ${classified.message} [${latencyMs}ms]`,
        status: classified.statusCode ?? 502,
      });
    }
  });
}
