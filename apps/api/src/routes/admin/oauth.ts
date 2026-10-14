import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ErrorCode,
  OAuthCompleteBodySchema,
  OAuthStartBodySchema,
} from '@manifold/shared';
import { getConfig } from '../../config/index.js';
import { encryptCredentials, parseKeyRing } from '../../crypto/encryption.js';
import { getDb } from '../../db/client.js';
import { accountsRepo, withConfigTransaction } from '../../db/repositories.js';
import { providerAccounts } from '../../db/schema.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { logger } from '../../observability/index.js';
import { getPreset } from '../../providers/presets.js';
import {
  serializeOAuthCredentials,
} from '../../services/credentials/oauth-strategy.js';
import {
  getFlowStore,
  getOAuthCoordinator,
  computeOAuthSubjectHash,
  OAuthError,
} from '../../services/oauth/index.js';
import {
  parseAndValidateAgyToken,
  parseRemoteModeBlob,
  enrichAgyAuth,
  agyAuthToOAuthTokens,
  AgyAuthFileError,
} from '../../services/oauth/drivers/antigravity-import.js';
import {
  antigravityDegradedProjectState,
  antigravityPersistStatus,
} from '../../services/oauth/drivers/antigravity-project-gate.js';
import { getSnapshotManager } from '../../snapshot/index.js';

const FlowParamsSchema = z.object({
  id: z.string().min(1),
});

const PresetParamsSchema = z.object({
  preset: z.string().min(1),
});

const AccountParamsSchema = z.object({
  id: z.string().min(1),
});

function handleOAuthError(err: unknown, reply: FastifyReply) {
  if (err instanceof OAuthError) {
    return reply.status(err.statusCode).send({
      error: {
        code: err.code,
        message: err.message,
        type: 'oauth_error',
      },
    });
  }

  const errObj = err as Error & { cause?: Error & { code?: string; hostname?: string; message?: string } };
  let message = errObj.message ?? 'Unknown OAuth error';
  if (errObj.cause?.code === 'ENOTFOUND' && errObj.cause.hostname) {
    message = `Cannot resolve provider host '${errObj.cause.hostname}'. Please check provider configuration or set its environment URL.`;
  } else if (errObj.cause?.message) {
    message += ` (${errObj.cause.message})`;
  } else if (errObj.cause?.code) {
    message += ` (${errObj.cause.code}${errObj.cause.hostname ? `: ${errObj.cause.hostname}` : ''})`;
  }

  logger.error({ err }, 'Unexpected OAuth route error');
  return reply.status(502).send({
    error: {
      code: 'oauth_provider_error',
      message: `OAuth operation failed: ${message}`,
      type: 'oauth_error',
    },
  });
}

export async function adminOAuthRoutes(fastify: FastifyInstance): Promise<void> {
  // 1. POST /api/admin/oauth/:preset/start (§6.3, Phase 16)
  fastify.post(
    '/api/admin/oauth/:preset/start',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const coordinator = getOAuthCoordinator();
      const sessionId = request.adminSession?.sessionId;
      if (!sessionId) {
        throw new GatewayError({ code: ErrorCode.UNAUTHORIZED, message: 'Admin session required', status: 401 });
      }

      const paramsRes = PresetParamsSchema.safeParse(request.params);
      if (!paramsRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_params', message: 'Invalid preset param' } });
      }

      const bodyRes = OAuthStartBodySchema.safeParse(request.body ?? {});
      if (!bodyRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_body', message: 'Invalid request body' } });
      }

      try {
        const result = await coordinator.startFlow(paramsRes.data.preset, sessionId, {
          accountId: bodyRes.data.accountId,
        });
        return await reply.status(200).send(result);
      } catch (err: unknown) {
        return handleOAuthError(err, reply);
      }
    },
  );

  // 2. POST /api/admin/oauth/complete (§6.3, Phase 16)
  fastify.post(
    '/api/admin/oauth/complete',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const sessionId = request.adminSession?.sessionId;
      if (!sessionId) {
        throw new GatewayError({ code: ErrorCode.UNAUTHORIZED, message: 'Admin session required', status: 401 });
      }

      const bodyRes = OAuthCompleteBodySchema.safeParse(request.body);
      if (!bodyRes.success) {
        return reply.status(400).send({
          error: {
            code: 'invalid_body',
            message: 'Both code and state are required to complete OAuth flow',
          },
        });
      }

      try {
        const coordinator = getOAuthCoordinator();
        const result = await coordinator.completePkceFlow({
          code: bodyRes.data.code,
          state: bodyRes.data.state,
          sessionId,
        });
        return await reply.status(200).send(result);
      } catch (err: unknown) {
        return handleOAuthError(err, reply);
      }
    },
  );

  // 3. GET /api/admin/oauth/flows/:id (§6.3, Rule R-63)
  fastify.get(
    '/api/admin/oauth/flows/:id',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const paramsRes = FlowParamsSchema.safeParse(request.params);
      if (!paramsRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_params', message: 'Invalid flow id' } });
      }

      const flowStore = getFlowStore();
      const flow = await flowStore.getFlow(paramsRes.data.id);
      if (!flow) {
        return reply.status(404).send({
          error: {
            code: 'flow_not_found',
            message: `OAuth flow not found: ${paramsRes.data.id}`,
          },
        });
      }

      // Safe response only (no tokens, codes, verifiers, secrets, R-45)
      return reply.status(200).send({
        flowId: flow.id,
        flowType: flow.flowType,
        status: flow.status,
        accountId: flow.accountId ?? undefined,
        userCode: flow.userCode ?? undefined,
        verificationUri: flow.verificationUri ?? undefined,
        intervalS: flow.intervalS ?? undefined,
        expiresAt: flow.expiresAt.toISOString(),
      });
    },
  );

  // 4. DELETE /api/admin/oauth/flows/:id (§6.3)
  fastify.delete(
    '/api/admin/oauth/flows/:id',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const sessionId = request.adminSession?.sessionId;
      if (!sessionId) {
        throw new GatewayError({ code: ErrorCode.UNAUTHORIZED, message: 'Admin session required', status: 401 });
      }

      const paramsRes = FlowParamsSchema.safeParse(request.params);
      if (!paramsRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_params', message: 'Invalid flow id' } });
      }

      const coordinator = getOAuthCoordinator();
      await coordinator.cancelFlow(paramsRes.data.id, sessionId);
      return reply.status(200).send({ success: true });
    },
  );

  // 5. POST /api/admin/accounts/:id/reconnect (§6.3)
  fastify.post(
    '/api/admin/accounts/:id/reconnect',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const sessionId = request.adminSession?.sessionId;
      if (!sessionId) {
        throw new GatewayError({ code: ErrorCode.UNAUTHORIZED, message: 'Admin session required', status: 401 });
      }

      const paramsRes = AccountParamsSchema.safeParse(request.params);
      if (!paramsRes.success) {
        return reply.status(400).send({ error: { code: 'invalid_params', message: 'Invalid account id' } });
      }

      const db = getDb();
      const coordinator = getOAuthCoordinator();
      const account = await accountsRepo.getById(db, paramsRes.data.id);
      if (!account) {
        return reply.status(404).send({
          error: {
            code: 'account_not_found',
            message: `Account not found: ${paramsRes.data.id}`,
          },
        });
      }

      try {
        const result = await coordinator.startFlow(account.provider, sessionId, {
          accountId: account.id,
        });
        return await reply.status(200).send(result);
      } catch (err: unknown) {
        return handleOAuthError(err, reply);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 6. POST /api/admin/oauth/antigravity/import — AGY CLI token file import
  // Ported from OmniRoute: src/lib/oauth/utils/agyAuthImport.ts
  // Accepts: { tokenFileContent: object } OR { apiKeyBlob: string }
  // ---------------------------------------------------------------------------

  const AgyImportBodySchema = z
    .object({
      tokenFileContent: z.unknown().optional(),
      apiKeyBlob: z.string().optional(),
      name: z.string().optional(),
      overwriteExisting: z.boolean().optional(),
    })
    .refine(
      (data) => data.tokenFileContent !== undefined || data.apiKeyBlob !== undefined,
      { message: 'Either tokenFileContent or apiKeyBlob must be provided' },
    );

  fastify.post(
    '/api/admin/oauth/antigravity/import',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const sessionId = request.adminSession?.sessionId;
      if (!sessionId) {
        throw new GatewayError({
          code: ErrorCode.UNAUTHORIZED,
          message: 'Admin session required',
          status: 401,
        });
      }

      const config = getConfig();
      if (!config.ENABLE_OAUTH_PROVIDERS) {
        return reply.status(404).send({
          error: { code: 'oauth_disabled', message: 'OAuth providers are currently disabled' },
        });
      }

      const bodyRes = AgyImportBodySchema.safeParse(request.body);
      if (!bodyRes.success) {
        return reply.status(400).send({
          error: {
            code: 'invalid_body',
            message: bodyRes.error.issues.map((i) => i.message).join('; '),
          },
        });
      }

      try {
        // 1. Parse token
        let parsed;
        if (bodyRes.data.apiKeyBlob) {
          parsed = parseRemoteModeBlob(bodyRes.data.apiKeyBlob);
        } else {
          parsed = parseAndValidateAgyToken(bodyRes.data.tokenFileContent);
        }

        // 2. Enrich with userinfo + projectId (bounded timeout)
        const enriched = await enrichAgyAuth(
          parsed,
          AbortSignal.timeout(10_000),
        );

        // 3. Convert to OAuthTokens
        const tokens = agyAuthToOAuthTokens(enriched);

        // 4. Identify (email or fallback)
        const email = enriched.email ?? 'agy-import@unknown';
        const subject = email;
        const subjectHash = computeOAuthSubjectHash('antigravity', subject);

        // 5. Check for duplicate
        const db = getDb();
        const { eq } = await import('drizzle-orm');
        const [existingWithSubject] = await db
          .select()
          .from(providerAccounts)
          .where(eq(providerAccounts.oauthSubjectHash, subjectHash));

        if (existingWithSubject && !bodyRes.data.overwriteExisting) {
          return reply.status(409).send({
            error: {
              code: 'oauth_duplicate_account',
              message:
                'An Antigravity account with this identity is already connected. ' +
                'Set overwriteExisting: true to replace it, or use Reconnect on the existing account.',
              existingAccountId: existingWithSubject.id,
            },
          });
        }

        // 6. Determine degraded state from project gate
        const degradedState = antigravityDegradedProjectState(
          'antigravity',
          tokens.providerData,
        );
        const statusFields = antigravityPersistStatus(degradedState);

        // 7. Serialize, encrypt, persist
        const keyring = parseKeyRing(config.ENC_KEYS);

        // Mask the email
        let maskedIdentity: string;
        if (email.includes('@')) {
          const parts = email.split('@');
          const user = parts[0] ?? '';
          const domain = parts[1] ?? '';
          maskedIdentity =
            user.length <= 2
              ? `${user.slice(0, 1)}***@${domain}`
              : `${user.slice(0, 1)}***${user.slice(-1)}@${domain}`;
        } else {
          maskedIdentity = 'agy-import';
        }

        const presetDef = getPreset('antigravity');

        if (existingWithSubject && bodyRes.data.overwriteExisting) {
          // Overwrite mode: update existing account
          const serialized = serializeOAuthCredentials(tokens);
          const encrypted = encryptCredentials(
            serialized,
            existingWithSubject.id,
            config.ENC_CURRENT_VERSION,
            keyring,
          );

          await withConfigTransaction(
            db,
            {
              action: 'agy_import_overwrite',
              actor: `admin_session:${sessionId}`,
              targetType: 'provider_account',
              targetId: existingWithSubject.id,
              details: { maskedIdentity, projectId: enriched.projectId },
            },
            async (tx) => {
              await tx
                .update(providerAccounts)
                .set({
                  credentialsEnc: encrypted,
                  encKeyVersion: config.ENC_CURRENT_VERSION,
                  credRev: existingWithSubject.credRev + 1,
                  ...statusFields,
                  oauthMeta: {
                    expires_at: tokens.expiresAt,
                    scopes: tokens.scopes,
                    last_refresh_at: new Date().toISOString(),
                    refresh_failures: 0,
                    connected_at: new Date().toISOString(),
                    flow_type: 'agy_import',
                    metadata: {
                      email: enriched.email,
                      projectId: enriched.projectId,
                      tier: enriched.tier,
                      authMethod: enriched.authMethod,
                    },
                  },
                  maskedIdentity,
                  updatedAt: new Date(),
                })
                .where(eq(providerAccounts.id, existingWithSubject.id));
            },
          );

          await getSnapshotManager()?.refresh();

          return reply.status(200).send({
            status: 'connected',
            accountId: existingWithSubject.id,
            maskedIdentity,
            projectId: enriched.projectId,
            overwritten: true,
            ...(degradedState ? { warning: degradedState.warning } : {}),
          });
        }

        // New account
        const newId = `acc_${crypto.randomBytes(12).toString('hex')}`;
        const label =
          bodyRes.data.name ??
          `${presetDef.displayName} (${maskedIdentity})`;
        const serialized = serializeOAuthCredentials(tokens);
        const encrypted = encryptCredentials(
          serialized,
          newId,
          config.ENC_CURRENT_VERSION,
          keyring,
        );

        await withConfigTransaction(
          db,
          {
            action: 'agy_import_connect',
            actor: `admin_session:${sessionId}`,
            targetType: 'provider_account',
            targetId: newId,
            details: { maskedIdentity, projectId: enriched.projectId },
          },
          async (tx) => {
            await tx.insert(providerAccounts).values({
              id: newId,
              provider: 'antigravity',
              label,
              credentialsEnc: encrypted,
              encKeyVersion: config.ENC_CURRENT_VERSION,
              priority: 0,
              enabled: true,
              ...statusFields,
              authType: 'oauth2_pkce',
              oauthMeta: {
                expires_at: tokens.expiresAt,
                scopes: tokens.scopes,
                last_refresh_at: new Date().toISOString(),
                refresh_failures: 0,
                connected_at: new Date().toISOString(),
                flow_type: 'agy_import',
                metadata: {
                  email: enriched.email,
                  projectId: enriched.projectId,
                  tier: enriched.tier,
                  authMethod: enriched.authMethod,
                },
              },
              maskedIdentity,
              credRev: 1,
              oauthSubjectHash: subjectHash,
            });
          },
        );

        await getSnapshotManager()?.refresh();

        logger.info(
          { accountId: newId, masked: maskedIdentity, projectId: enriched.projectId },
          'AGY CLI token imported successfully',
        );

        return reply.status(201).send({
          status: 'connected',
          accountId: newId,
          maskedIdentity,
          projectId: enriched.projectId,
          ...(degradedState ? { warning: degradedState.warning } : {}),
        });
      } catch (err: unknown) {
        if (err instanceof AgyAuthFileError) {
          return reply.status(err.status).send({
            error: { code: err.code, message: err.message, type: 'agy_import_error' },
          });
        }
        return handleOAuthError(err, reply);
      }
    },
  );
}
