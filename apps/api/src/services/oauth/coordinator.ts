import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { EnvironmentConfig } from '@manifold/shared';
import { encryptCredentials, type KeyRing } from '../../crypto/encryption.js';
import type { GatewayDb } from '../../db/client.js';
import { withConfigTransaction } from '../../db/repositories.js';
import { oauthFlows, providerAccounts } from '../../db/schema.js';
import { logger } from '../../observability/index.js';
import { getPreset } from '../../providers/presets.js';
import type { SnapshotManager } from '../../snapshot/manager.js';
import { serializeOAuthCredentials } from '../credentials/oauth-strategy.js';
import { DevicePollerRegistry } from './device-poller.js';
import { OAuthError } from './errors.js';
import { FlowStore, hashState } from './flow-store.js';
import type { OAuthDriver, OAuthTokens } from './types.js';

export function computeOAuthSubjectHash(preset: string, subject: string): string {
  return crypto
    .createHash('sha256')
    .update(`${preset}:${subject}`, 'utf8')
    .digest('hex');
}

export class OAuthCoordinator {
  private drivers = new Map<string, OAuthDriver>();
  public readonly pollerRegistry = new DevicePollerRegistry();

  constructor(
    private readonly db: GatewayDb,
    private readonly config: EnvironmentConfig,
    private readonly keyring: KeyRing,
    private readonly flowStore: FlowStore,
    private readonly snapshotManager: SnapshotManager,
  ) {}

  registerDriver(preset: string, driver: OAuthDriver): void {
    this.drivers.set(preset, driver);
  }

  getDriver(preset: string): OAuthDriver {
    const driver = this.drivers.get(preset);
    if (!driver) {
      throw new OAuthError('oauth_disabled', `No OAuth driver registered for preset: ${preset}`);
    }
    return driver;
  }

  /**
   * Start an OAuth flow (PKCE or Device).
   */
  async startFlow(
    presetId: string,
    sessionId: string,
    options?: { accountId?: string },
  ): Promise<
    | { flowId: string; flowType: 'pkce'; authorizationUrl: string }
    | {
        flowId: string;
        flowType: 'device';
        userCode: string;
        verificationUri: string;
        expiresAt: string;
        intervalS: number;
      }
  > {
    // 1. Check feature flag (Rule R-67)
    if (!this.config.ENABLE_OAUTH_PROVIDERS) {
      throw new OAuthError('oauth_disabled', 'OAuth providers are currently disabled');
    }

    // 2. Validate preset
    let preset;
    try {
      preset = getPreset(presetId);
    } catch {
      throw new OAuthError('oauth_disabled', `Unknown preset: ${presetId}`);
    }

    if (preset.category !== 'oauth' && !preset.authType.startsWith('oauth2_')) {
      throw new OAuthError('oauth_disabled', `Preset ${presetId} does not support OAuth`);
    }

    // Rule R-68: terms_blocked presets can never be enabled
    if (preset.readiness === 'terms_blocked') {
      throw new OAuthError(
        'oauth_disabled',
        `Preset ${presetId} is blocked by provider terms of service (Rule R-68)`,
      );
    }

    // 3. Rate limits & Pending flow caps (Rule R-62)
    const totalPending = await this.flowStore.countPendingFlows();
    if (totalPending >= this.config.OAUTH_MAX_PENDING_FLOWS) {
      throw new OAuthError(
        'oauth_flow_limit',
        `Maximum pending OAuth flows exceeded (limit: ${this.config.OAUTH_MAX_PENDING_FLOWS})`,
      );
    }

    const sessionPresetPending = await this.flowStore.countPendingFlows({
      sessionId,
      preset: presetId,
    });
    if (sessionPresetPending >= 1) {
      throw new OAuthError(
        'oauth_flow_limit',
        `You already have an active pending flow for ${presetId}. Please complete or cancel it.`,
      );
    }

    const driver = this.getDriver(presetId);
    const ttlSeconds = this.config.OAUTH_FLOW_TTL_SECONDS;

    // 4. PKCE Flow
    if (preset.authType === 'oauth2_pkce') {
      if (!driver.buildAuthorizationUrl) {
        throw new OAuthError('oauth_provider_error', 'Driver does not support PKCE authorization URL');
      }

      const redirectUri = `${this.config.PUBLIC_ORIGIN.replace(/\/$/, '')}/dashboard/oauth/callback`;

      const { flowId, state, challenge } = await this.flowStore.createPkceFlow({
        preset: presetId,
        sessionId,
        accountId: options?.accountId,
        ttlSeconds,
        keyVersion: this.config.ENC_CURRENT_VERSION,
        keyring: this.keyring,
      });

      const authorizationUrl = driver.buildAuthorizationUrl({
        state,
        challenge,
        redirectUri,
      });

      logger.info({ preset: presetId, flowId, flowType: 'pkce' }, 'OAuth PKCE flow started');

      return {
        flowId,
        flowType: 'pkce',
        authorizationUrl,
      };
    }

    // 5. Device Flow (Rule R-58, Section 5.4)
    if (preset.authType === 'oauth2_device') {
      if (!driver.startDevice || !driver.pollDevice) {
        throw new OAuthError('oauth_provider_error', 'Driver does not support device flow');
      }

      const abortController = new AbortController();
      const deviceRes = await driver.startDevice({ signal: abortController.signal });

      const { flowId, expiresAt } = await this.flowStore.createDeviceFlow({
        preset: presetId,
        sessionId,
        accountId: options?.accountId,
        userCode: deviceRes.userCode,
        verificationUri: deviceRes.verificationUri,
        intervalS: deviceRes.intervalS,
        expiresInS: deviceRes.expiresInS,
      });

      // Start in-memory background poller (device code strictly in memory, R-58)
      this.pollerRegistry.start({
        flowId,
        driver,
        deviceCode: deviceRes.deviceCode,
        initialIntervalS: deviceRes.intervalS,
        expiresAt,
        onApproved: async (tokens) => {
          try {
            await this.completeTokensPersist({
              flowId,
              preset: presetId,
              tokens,
              reconnectAccountId: options?.accountId,
              sessionId,
            });
          } catch (err: unknown) {
            logger.error({ flowId, err: (err as Error).message }, 'Failed persisting approved device flow');
            await this.flowStore.updateFlowStatus(flowId, 'failed');
          }
        },
        onDenied: async () => {
          logger.info({ flowId }, 'OAuth device flow denied by user');
          await this.flowStore.updateFlowStatus(flowId, 'denied');
        },
        onExpired: async () => {
          logger.info({ flowId }, 'OAuth device flow expired');
          await this.flowStore.updateFlowStatus(flowId, 'expired');
        },
        onError: async () => {
          await this.flowStore.updateFlowStatus(flowId, 'failed');
        },
      });

      logger.info({ preset: presetId, flowId, flowType: 'device' }, 'OAuth device flow started');

      return {
        flowId,
        flowType: 'device',
        userCode: deviceRes.userCode,
        verificationUri: deviceRes.verificationUri,
        expiresAt: expiresAt.toISOString(),
        intervalS: deviceRes.intervalS,
      };
    }

    throw new OAuthError('oauth_disabled', `Unsupported OAuth authType: ${preset.authType}`);
  }

  /**
   * Complete a PKCE flow.
   */
  async completePkceFlow(params: {
    code: string;
    state: string;
    sessionId: string;
  }): Promise<{ flowId: string; status: 'connected'; accountId: string; maskedIdentity: string }> {
    if (!this.config.ENABLE_OAUTH_PROVIDERS) {
      throw new OAuthError('oauth_disabled', 'OAuth providers are currently disabled');
    }

    // 1. Idempotency check: if already connected for this state and session (e.g. duplicate frontend request or StrictMode)
    const stateHash = hashState(params.state);
    const existingFlow = await this.flowStore.getFlowByStateHash(stateHash, params.sessionId);
    if (existingFlow && existingFlow.status === 'connected' && existingFlow.accountId) {
      const [existingAccount] = await this.db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, existingFlow.accountId));
      if (existingAccount) {
        logger.info(
          { flowId: existingFlow.id, accountId: existingFlow.accountId },
          'OAuth PKCE flow already connected; returning idempotent result',
        );
        return {
          flowId: existingFlow.id,
          status: 'connected',
          accountId: existingFlow.accountId,
          maskedIdentity: existingAccount.maskedIdentity ?? 'Connected account',
        };
      }
    }

    // 2. Atomically consume the flow (Rule R-58, single-use, verified session)
    const { flow, verifier } = await this.flowStore.consumePkceFlow({
      state: params.state,
      sessionId: params.sessionId,
    });

    const driver = this.getDriver(flow.preset);
    if (!driver.exchangeCode) {
      throw new OAuthError('oauth_provider_error', 'Driver does not support exchangeCode');
    }

    const redirectUri = `${this.config.PUBLIC_ORIGIN.replace(/\/$/, '')}/dashboard/oauth/callback`;
    const abortController = new AbortController();

    // 2. Exchange authorization code
    let tokens: OAuthTokens;
    try {
      tokens = await driver.exchangeCode({
        code: params.code,
        verifier,
        redirectUri,
        signal: abortController.signal,
      });
    } catch (err: unknown) {
      logger.error({ flowId: flow.id, err: (err as Error).message }, 'OAuth code exchange failed');
      await this.flowStore.updateFlowStatus(flow.id, 'failed');
      throw err;
    }

    // 3. Persist and patch
    const result = await this.completeTokensPersist({
      flowId: flow.id,
      preset: flow.preset,
      tokens,
      reconnectAccountId: flow.accountId ?? undefined,
      sessionId: params.sessionId,
    });

    return {
      flowId: flow.id,
      status: 'connected',
      accountId: result.accountId,
      maskedIdentity: result.maskedIdentity,
    };
  }

  /**
   * Common persist implementation for PKCE & Device flows (§5.6).
   */
  private async completeTokensPersist(params: {
    flowId: string;
    preset: string;
    tokens: OAuthTokens;
    reconnectAccountId?: string;
    sessionId: string;
  }): Promise<{ accountId: string; maskedIdentity: string }> {
    const { flowId, preset, tokens, reconnectAccountId, sessionId } = params;
    const driver = this.getDriver(preset);

    const abortController = new AbortController();
    const identity = await driver.identify({ tokens, signal: abortController.signal });
    const subjectHash = computeOAuthSubjectHash(preset, identity.subject);

    const oauthMeta = {
      expires_at: tokens.expiresAt,
      scopes: tokens.scopes,
      last_refresh_at: new Date().toISOString(),
      refresh_failures: 0,
      connected_at: new Date().toISOString(),
      flow_type: reconnectAccountId ? 'reconnect' : 'initial',
      metadata: identity.metadata ?? {},
    };

    let targetAccountId = reconnectAccountId;

    if (reconnectAccountId) {
      // Reconnect mode (Rule R-65)
      const [existing] = await this.db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, reconnectAccountId));

      if (!existing) {
        throw new OAuthError('oauth_account_mismatch', 'Account to reconnect was not found');
      }

      // Must verify the same provider subject, or refuse!
      if (existing.oauthSubjectHash && existing.oauthSubjectHash !== subjectHash) {
        logger.warn(
          { reconnectAccountId, existingHash: existing.oauthSubjectHash, newHash: subjectHash },
          'OAuth reconnect rejected: subject mismatch',
        );
        throw new OAuthError(
          'oauth_account_mismatch',
          'Reconnect returned a different provider account. Please connect with the original account.',
        );
      }

      const serialized = serializeOAuthCredentials(tokens);
      const encrypted = encryptCredentials(
        serialized,
        existing.id,
        this.config.ENC_CURRENT_VERSION,
        this.keyring,
      );

      await withConfigTransaction(
        this.db,
        {
          action: 'oauth_reconnected',
          actor: `admin_session:${sessionId}`,
          targetType: 'provider_account',
          targetId: existing.id,
          details: {
            preset,
            flowId,
            maskedIdentity: identity.masked,
          },
        },
        async (tx) => {
          await tx
            .update(providerAccounts)
            .set({
              credentialsEnc: encrypted,
              encKeyVersion: this.config.ENC_CURRENT_VERSION,
              credRev: existing.credRev + 1,
              status: 'healthy',
              oauthMeta,
              maskedIdentity: identity.masked,
              oauthSubjectHash: subjectHash,
              updatedAt: new Date(),
            })
            .where(eq(providerAccounts.id, existing.id));

          await tx
            .update(oauthFlows)
            .set({ status: 'connected', accountId: existing.id })
            .where(eq(oauthFlows.id, flowId));
        },
      );

      targetAccountId = existing.id;
    } else {
      // New Connect mode (Rule §5.6 duplicate protection)
      const [existingWithSubject] = await this.db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.oauthSubjectHash, subjectHash));

      if (existingWithSubject) {
        throw new OAuthError(
          'oauth_duplicate_account',
          'That provider account is already connected. Use Reconnect on the existing account.',
        );
      }

      const newId = `acc_${crypto.randomBytes(12).toString('hex')}`;
      const serialized = serializeOAuthCredentials(tokens);
      const encrypted = encryptCredentials(
        serialized,
        newId,
        this.config.ENC_CURRENT_VERSION,
        this.keyring,
      );

      const presetDef = getPreset(preset);
      const label = `${presetDef.displayName} (${identity.masked})`;

      await withConfigTransaction(
        this.db,
        {
          action: 'oauth_connected',
          actor: `admin_session:${sessionId}`,
          targetType: 'provider_account',
          targetId: newId,
          details: {
            preset,
            flowId,
            maskedIdentity: identity.masked,
          },
        },
        async (tx) => {
          await tx.insert(providerAccounts).values({
            id: newId,
            provider: preset,
            label,
            credentialsEnc: encrypted,
            encKeyVersion: this.config.ENC_CURRENT_VERSION,
            priority: 0,
            enabled: true,
            status: 'healthy',
            authType: presetDef.authType,
            oauthMeta,
            maskedIdentity: identity.masked,
            credRev: 1,
            oauthSubjectHash: subjectHash,
          });

          await tx
            .update(oauthFlows)
            .set({ status: 'connected', accountId: newId })
            .where(eq(oauthFlows.id, flowId));
        },
      );

      targetAccountId = newId;
    }

    // Refresh snapshot so newly created accounts are available in memory
    await this.snapshotManager.refresh();

    // Patch the in-memory snapshot (Rule R-60: access token and expiry only)
    this.snapshotManager.patchAccountCredentials(
      targetAccountId,
      tokens.accessToken,
      tokens.expiresAt,
      'healthy',
    );

    return {
      accountId: targetAccountId,
      maskedIdentity: identity.masked,
    };
  }

  /**
   * Cancel an active flow.
   */
  async cancelFlow(flowId: string, sessionId: string): Promise<boolean> {
    this.pollerRegistry.cancel(flowId);
    const cancelled = await this.flowStore.cancelFlow(flowId, sessionId);
    if (cancelled) {
      logger.info({ flowId }, 'OAuth flow cancelled');
    }
    return cancelled;
  }
}
