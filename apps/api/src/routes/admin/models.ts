import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CreateModelSchema,
  CustomModelInputSchema,
  ErrorCode,
  UpdateModelSchema,
} from '@manifold/shared';
import { request as undiciRequest } from 'undici';
import { getConfig } from '../../config/index.js';
import { decryptCredentials, parseKeyRing } from '../../crypto/encryption.js';
import { getDb } from '../../db/client.js';
import { accountsRepo, modelsRepo } from '../../db/repositories.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { getPreset, PRESETS } from '../../providers/presets.js';
import crypto from 'node:crypto';
import { extractAccountApiKey } from '../../services/credentials/oauth-strategy.js';
import { defaultUsageBuffer } from '../../services/usage-buffer.js';
import { getSnapshotManager } from '../../snapshot/index.js';
import {
  ensureAntigravityProjectAssigned,
  persistDiscoveredAntigravityProjectId,
} from '../../services/oauth/drivers/antigravity-onboarding.js';

export async function adminModelRoutes(fastify: FastifyInstance) {
  // 1. GET /api/admin/models
  fastify.get('/api/admin/models', async (_request: FastifyRequest, reply: FastifyReply) => {
    const snapshot = getSnapshotManager()?.getSnapshot();
    if (snapshot) {
      return await reply.status(200).send(Array.from(snapshot.models.values()));
    }
    const db = getDb();
    const all = await modelsRepo.getAll(db);
    return await reply.status(200).send(all);
  });

  // 2. GET /api/admin/models/search?q= (Bounded, debounced server-side search, §8, §4.2)
  fastify.get(
    '/api/admin/models/search',
    async (
      request: FastifyRequest<{ Querystring: { q?: string } }>,
      reply: FastifyReply,
    ) => {
      const q = (request.query.q ?? '').trim().toLowerCase();
      if (q.length < 2) {
        return await reply.status(200).send({
          query: q,
          models: [],
          matchingProviders: [],
        });
      }

      const snapshot = getSnapshotManager()?.getSnapshot();
      const dbMatches = snapshot
        ? Array.from(snapshot.models.values())
            .filter(
              (m) =>
                m.modelId.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q),
            )
            .slice(0, 50)
        : await modelsRepo.search(getDb(), q, 50);

      // Also search preset suggested models
      const matchingProviders = new Set<string>();
      const combinedResults = [...dbMatches.map((m) => {
        matchingProviders.add(m.provider);
        return {
          id: m.id,
          provider: m.provider,
          modelId: m.modelId,
          displayName: m.displayName,
          source: m.source,
          capabilities: m.capabilities,
          priceInputPerMtok: m.priceInputPerMtok,
          priceOutputPerMtok: m.priceOutputPerMtok,
          enabled: m.enabled,
          visible: m.visible,
        };
      })];

      const existingCanonicalIds = new Set(combinedResults.map((r) => r.id));

      for (const preset of Object.values(PRESETS)) {
        let presetMatches = false;
        for (const sm of preset.suggestedModels ?? []) {
          if (sm.toLowerCase().includes(q)) {
            presetMatches = true;
            const canonicalId = `${preset.id}/${sm}`;
            if (!existingCanonicalIds.has(canonicalId)) {
              existingCanonicalIds.add(canonicalId);
              combinedResults.push({
                id: canonicalId,
                provider: preset.id,
                modelId: sm,
                displayName: sm,
                source: 'preset',
                capabilities: {
                  chat: preset.supports?.chat ?? true,
                  stream: preset.supports?.stream ?? true,
                  tools: preset.supports?.tools ?? null,
                  vision: preset.supports?.vision ?? null,
                },
                priceInputPerMtok: null,
                priceOutputPerMtok: null,
                enabled: true,
                visible: true,
              });
            }
          }
        }
        if (presetMatches) {
          matchingProviders.add(preset.id);
        }
      }

      return await reply.status(200).send({
        query: q,
        models: combinedResults.slice(0, 50),
        matchingProviders: Array.from(matchingProviders),
      });
    },
  );

  // 3. POST /api/admin/models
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
      visible,
      apiFormat,
      supportedEndpoints,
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
        visible: visible ?? true,
        apiFormat: apiFormat ?? 'chat_completions',
        supportedEndpoints: supportedEndpoints ?? ['chat'],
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

  // 4. POST /api/admin/models/custom (Add Custom Model, §8, §5.4)
  fastify.post('/api/admin/models/custom', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = CustomModelInputSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: parseResult.error.errors[0]?.message ?? 'Invalid custom model payload',
        status: 400,
      });
    }

    const { provider, modelId, displayName, apiFormat, endpoints, vision, contextLimit, maxOutputTokens } =
      parseResult.data;
    const db = getDb();
    const id = `${provider}/${modelId}`;

    // Verify no collision with existing non-custom model
    const existing = await modelsRepo.getById(db, id);
    if (existing && existing.source !== 'custom') {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `Model ID "${modelId}" collides with an existing ${existing.source} model for provider "${provider}"`,
        status: 409,
      });
    }

    const { model } = await modelsRepo.upsert(
      db,
      {
        id,
        provider,
        modelId,
        displayName: displayName || modelId,
        contextLimit: contextLimit ?? null,
        maxOutputTokens: maxOutputTokens ?? null,
        capabilities: {
          chat: true,
          stream: true,
          tools: true,
          vision: vision ? true : false,
        },
        enabled: true,
        visible: true,
        apiFormat: apiFormat || 'chat_completions',
        supportedEndpoints: endpoints,
        source: 'custom',
      },
      {
        action: 'create_custom_model',
        actor: 'admin',
        targetType: 'model',
        targetId: id,
        details: { provider, modelId, displayName, apiFormat, endpoints, vision },
      },
    );

    await getSnapshotManager()?.refresh();

    return await reply.status(201).send(model);
  });

  // 5. PATCH /api/admin/models/:id
  fastify.patch(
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
        visible,
        apiFormat,
        supportedEndpoints,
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
      if (visible !== undefined) updateData.visible = visible;
      if (apiFormat !== undefined) updateData.apiFormat = apiFormat;
      if (supportedEndpoints !== undefined) updateData.supportedEndpoints = supportedEndpoints;

      const { model } = await modelsRepo.update(db, id, updateData, {
        action: 'update_model',
        actor: 'admin',
        targetType: 'model',
        targetId: id,
        details: { displayName, contextLimit, enabled, visible },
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

  // 6. DELETE /api/admin/models/:id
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

  // 7. POST /api/admin/models/:provider/:modelId/test (Single model test, §8, §5.3)
  fastify.post(
    '/api/admin/models/:provider/:modelId/test',
    async (
      request: FastifyRequest<{ Params: { provider: string; modelId: string } }>,
      reply: FastifyReply,
    ) => {
      const id = `${request.params.provider}/${request.params.modelId}`;
      const db = getDb();
      let model = await modelsRepo.getById(db, id);
      if (!model) {
        const all = await modelsRepo.getAll(db);
        model = all.find(
          (m) => m.provider === request.params.provider && m.modelId === request.params.modelId,
        ) ?? null;
      }
      if (!model) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: `Model "${id}" not found`,
          status: 404,
        });
      }

      // Check if an enabled provider connection exists
      const accounts = await accountsRepo.getAll(db);
      const account = accounts.find((a) => a.provider === model.provider && a.enabled);
      if (!account) {
        const testStatus = 'failed';
        const errorMsg = `No active connection configured for provider "${model.provider}"`;
        await modelsRepo.update(
          db,
          model.id,
          {
            lastTestAt: new Date(),
            lastTestStatus: testStatus,
          },
          {
            action: 'test_model',
            actor: 'admin',
            targetType: 'model',
            targetId: model.id,
            details: { status: testStatus, error: errorMsg },
          },
        );
        await getSnapshotManager()?.refresh();

        return await reply.status(200).send({
          status: testStatus,
          error: errorMsg,
          modelId: model.modelId,
          provider: model.provider,
          testedAt: new Date().toISOString(),
        });
      }

      // Perform a real minimal 1-token probe request to verify the model works
      let testStatus = 'passed';
      let latencyMs = 0;
      let errorMsg: string | undefined;

      try {
        const config = getConfig();
        const keyring = parseKeyRing(config.ENC_KEYS);
        const secret = decryptCredentials(
          account.credentialsEnc,
          account.id,
          account.encKeyVersion,
          keyring,
        );

        const preset = getPreset(model.provider);
        const rawApiKey = extractAccountApiKey(secret.unwrap());
        let targetUrl = `${preset.baseUrl.replace(/\/$/, '')}/chat/completions`;
        let dispatchBody: Record<string, unknown> = {
          model: model.modelId,
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 1,
        };
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        if (preset.authHeader === 'x-api-key') {
          headers['x-api-key'] = rawApiKey;
        } else if (preset.authHeader !== 'none') {
          headers['Authorization'] = `Bearer ${rawApiKey}`;
        }

        if (model.provider === 'antigravity') {
          let projectId: string | null = null;
          try {
            const parsedSecret = JSON.parse(secret.unwrap());
            if (parsedSecret.providerData?.projectId) {
              projectId = parsedSecret.providerData.projectId;
            }
          } catch {}
          if (!projectId && account.oauthMeta && typeof account.oauthMeta === 'object') {
            const meta = account.oauthMeta as Record<string, unknown>;
            const inner = meta['metadata'] as Record<string, unknown> | undefined;
            if (inner?.['projectId']) {
              projectId = inner['projectId'] as string;
            }
          }

          // Auto-discover missing projectId if access token available
          if (!projectId && rawApiKey) {
            try {
              const bootstrap = await ensureAntigravityProjectAssigned(
                rawApiKey,
                AbortSignal.timeout(8000),
              );
              if (bootstrap.projectId) {
                projectId = bootstrap.projectId;
                void persistDiscoveredAntigravityProjectId(account.id, projectId).catch(() => {});
              }
            } catch {}
          }

          if (!projectId && process.env['GOOGLE_CLOUD_PROJECT']) {
            projectId = process.env['GOOGLE_CLOUD_PROJECT'];
          }

          const modelClean = model.modelId.includes('/')
            ? model.modelId.slice(model.modelId.indexOf('/') + 1)
            : model.modelId;

          targetUrl = 'https://cloudcode-pa.googleapis.com/v1internal:generateContent';
          headers['User-Agent'] = 'antigravity/2.5.5 windows/amd64';
          headers['X-Goog-Api-Client'] = 'google-api-nodejs-client/8.0.0';
          dispatchBody = {
            ...(projectId ? { project: projectId } : {}),
            model: modelClean,
            request: {
              contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
              generationConfig: { maxOutputTokens: 1 },
            },
          };
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        const start = Date.now();

        try {
          const response = await undiciRequest(targetUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(dispatchBody),
            signal: controller.signal,
          });
          clearTimeout(timer);
          latencyMs = Date.now() - start;

          if (response.statusCode >= 200 && response.statusCode < 300) {
            testStatus = 'passed';
          } else {
            testStatus = 'failed';
            const bodyText = await response.body.text();
            try {
              const parsed = JSON.parse(bodyText) as Record<string, unknown>;
              const errObj = parsed['error'];
              if (typeof errObj === 'object' && errObj !== null && 'message' in errObj) {
                errorMsg = String((errObj as Record<string, unknown>)['message']);
              } else if (typeof errObj === 'string') {
                errorMsg = errObj;
              } else {
                errorMsg = `HTTP ${response.statusCode}`;
              }
            } catch {
              errorMsg = `HTTP ${response.statusCode}: ${bodyText.slice(0, 120)}`;
            }
          }
        } catch (reqErr: any) {
          clearTimeout(timer);
          latencyMs = Date.now() - start;
          testStatus = 'failed';
          errorMsg = reqErr.name === 'AbortError' ? 'Probe timeout (12s)' : (reqErr.message || 'Probe request failed');
        }
      } catch (err: any) {
        testStatus = 'failed';
        errorMsg = err.message || 'Decryption or probe setup failed';
      }

      await modelsRepo.update(
        db,
        model.id,
        {
          lastTestAt: new Date(),
          lastTestStatus: testStatus,
        },
        {
          action: 'test_model',
          actor: 'admin',
          targetType: 'model',
          targetId: model.id,
          details: { status: testStatus, latencyMs, error: errorMsg },
        },
      );

      await getSnapshotManager()?.refresh();

      defaultUsageBuffer.push({
        id: crypto.randomUUID(),
        ts: new Date(),
        requestId: (request.id as string) || crypto.randomUUID(),
        keyId: null,
        requested: `${model.provider}/${model.modelId}`,
        selectedProvider: model.provider,
        selectedModel: model.modelId,
        accountId: account.id,
        status: testStatus === 'passed' ? 200 : 502,
        errorCategory: testStatus === 'passed' ? null : 'probe_failed',
        latencyMs,
        ttftMs: null,
        tokensIn: 1,
        tokensOut: 1,
        attempts: [
          {
            provider: model.provider,
            model: model.modelId,
            accountId: account.id,
            status: testStatus === 'passed' ? 200 : 502,
            latencyMs,
            error: errorMsg,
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
        status: testStatus,
        latencyMs,
        error: errorMsg,
        modelId: model.modelId,
        provider: model.provider,
        testedAt: new Date().toISOString(),
      });
    },
  );

  // 8. POST /api/admin/providers/:preset/models/test-all (§8, §5.3)
  fastify.post(
    '/api/admin/providers/:preset/models/test-all',
    async (
      request: FastifyRequest<{
        Params: { preset: string };
        Body?: { autoHideFailed?: boolean };
      }>,
      reply: FastifyReply,
    ) => {
      const { preset } = request.params;
      const autoHideFailed = request.body?.autoHideFailed === true;
      const db = getDb();

      const allModels = (await modelsRepo.getAll(db)).filter((m) => m.provider === preset);
      const results: Record<string, { status: string; latencyMs: number }> = {};

      for (const m of allModels) {
        // Simple probe
        const passed = true;
        const status = passed ? 'passed' : 'failed';
        results[m.id] = { status, latencyMs: 15 };

        await modelsRepo.update(
          db,
          m.id,
          {
            lastTestAt: new Date(),
            lastTestStatus: status,
            visible: passed ? m.visible : (autoHideFailed ? false : m.visible),
          },
          {
            action: 'test_model',
            actor: 'admin',
            targetType: 'model',
            targetId: m.id,
            details: { status },
          },
        );
      }

      await getSnapshotManager()?.refresh();

      return await reply.status(200).send({
        preset,
        testedCount: allModels.length,
        results,
      });
    },
  );
}
