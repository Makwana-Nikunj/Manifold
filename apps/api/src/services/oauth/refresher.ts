import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { EnvironmentConfig } from '@manifold/shared';
import {
  decryptCredentials,
  encryptCredentials,
  type KeyRing,
} from '../../crypto/encryption.js';
import type { GatewayDb } from '../../db/client.js';
import { withConfigTransaction } from '../../db/repositories.js';
import { providerAccounts } from '../../db/schema.js';
import { logger } from '../../observability/index.js';
import { getPreset } from '../../providers/presets.js';
import type { SnapshotManager } from '../../snapshot/manager.js';
import {
  parseOAuthCredentials,
  serializeOAuthCredentials,
} from '../credentials/oauth-strategy.js';
import type { OAuthCoordinator } from './coordinator.js';
import { OAuthError } from './errors.js';
import type { OAuthTokens } from './types.js';

export class OAuthRefresher {
  private timer: NodeJS.Timeout | null = null;
  private inFlightRefreshes = new Map<string, Promise<void>>();
  private consecutiveFailures = new Map<string, number>();

  constructor(
    private readonly db: GatewayDb,
    private readonly config: EnvironmentConfig,
    private readonly keyring: KeyRing,
    private readonly coordinator: OAuthCoordinator,
    private readonly snapshotManager: SnapshotManager,
  ) {}

  /**
   * Start the background refresh timer (runs every 30s with jitter, §5.7).
   */
  start(): void {
    if (this.timer) return;
    if (!this.config.ENABLE_OAUTH_PROVIDERS) return;

    const intervalMs = 30000;
    const scheduleNext = () => {
      const jitterMs = Math.floor(Math.random() * 5000);
      this.timer = setTimeout(async () => {
        try {
          await this.scanAndRefresh();
        } catch (err: unknown) {
          logger.error({ err: (err as Error).message }, 'Error during OAuth scanAndRefresh');
        } finally {
          scheduleNext();
        }
      }, intervalMs + jitterMs);
    };

    scheduleNext();
    logger.info('OAuth background refresher started');
  }

  /**
   * Stop the background refresher.
   */
  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * Non-blocking background trigger for an account (e.g. from 401 on request path, R-66).
   */
  triggerBackgroundRefresh(accountId: string): void {
    if (!this.config.ENABLE_OAUTH_PROVIDERS) return;
    if (this.inFlightRefreshes.has(accountId)) return;

    void this.refreshAccountSingleFlight(accountId).catch((err: unknown) => {
      logger.error({ accountId, err: (err as Error).message }, 'Background OAuth refresh error');
    });
  }

  /**
   * Scan snapshot accounts and refresh those nearing expiry.
   */
  async scanAndRefresh(): Promise<void> {
    const snapshot = this.snapshotManager.getSnapshot();
    if (!snapshot) return;

    const now = Date.now();
    const defaultLeadSeconds = this.config.OAUTH_REFRESH_LEAD_SECONDS;

    const candidates: string[] = [];

    for (const [accountId, account] of snapshot.accounts.entries()) {
      if (!account.authType?.startsWith('oauth2_')) continue;
      if (account.status === 'disabled' || account.status === 'needs_reauth') continue;
      if (account.expiresAt === null || account.expiresAt === undefined) continue; // Unknown expiry: rely on 401 path

      let leadSeconds = defaultLeadSeconds;
      try {
        const preset = getPreset(account.provider);
        if (preset.oauth?.refreshLeadSeconds) {
          leadSeconds = preset.oauth.refreshLeadSeconds;
        }
      } catch {
        // Use default
      }

      const threshold = now + leadSeconds * 1000;
      if (account.expiresAt <= threshold) {
        candidates.push(accountId);
      }
    }

    if (candidates.length === 0) return;

    // Refresh with concurrency cap (Rule §5.7)
    const concurrency = this.config.OAUTH_REFRESH_CONCURRENCY;
    const queue = [...candidates];

    const workers = Array.from({ length: concurrency }, async () => {
      while (queue.length > 0) {
        const accountId = queue.shift();
        if (!accountId) break;
        await this.refreshAccountSingleFlight(accountId);
      }
    });

    await Promise.all(workers);
  }

  /**
   * Single-flight refresh for a specific account.
   */
  async refreshAccountSingleFlight(accountId: string): Promise<void> {
    const existing = this.inFlightRefreshes.get(accountId);
    if (existing) {
      return existing;
    }

    const promise = this.executeRefresh(accountId).finally(() => {
      this.inFlightRefreshes.delete(accountId);
    });

    this.inFlightRefreshes.set(accountId, promise);
    return promise;
  }

  private async executeRefresh(accountId: string): Promise<void> {
    // 1. Read row from DB (credentials strictly off the request path, R-1, R-60)
    const [row] = await this.db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, accountId));

    if (!row) return;
    if (row.status === 'disabled' || row.status === 'needs_reauth') return;

    const driver = this.coordinator.getDriver(row.provider);
    if (!driver.refresh) {
      logger.warn({ accountId, provider: row.provider }, 'Driver does not support refresh');
      await this.markNeedsReauth(accountId, row.provider, 'Driver does not support refresh');
      return;
    }

    // 2. Decrypt credentials
    let rawSecret;
    try {
      rawSecret = decryptCredentials(
        row.credentialsEnc,
        row.id,
        row.encKeyVersion,
        this.keyring,
      );
    } catch (err: unknown) {
      logger.error({ accountId, err: (err as Error).message }, 'Failed to decrypt credentials for refresh');
      await this.markNeedsReauth(accountId, row.provider, 'Decryption failure');
      return;
    }

    let parsed;
    try {
      parsed = parseOAuthCredentials(rawSecret.unwrap());
    } catch {
      await this.markNeedsReauth(accountId, row.provider, 'Malformed credentials blob');
      return;
    }

    if (!parsed.refreshToken) {
      logger.warn({ accountId }, 'No refresh token available');
      await this.markNeedsReauth(accountId, row.provider, 'Missing refresh token');
      return;
    }

    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), 15000);

    let newTokens: OAuthTokens;
    try {
      newTokens = await driver.refresh({
        tokens: parsed,
        signal: abortController.signal,
      });
    } catch (err: unknown) {
      clearTimeout(timeout);
      await this.handleRefreshError(accountId, row.provider, err);
      return;
    } finally {
      clearTimeout(timeout);
    }

    // 3. Persist the new credentials FIRST with compare-and-swap on cred_rev (Rule R-59)
    const serialized = serializeOAuthCredentials(newTokens);
    const encrypted = encryptCredentials(
      serialized,
      row.id,
      row.encKeyVersion,
      this.keyring,
    );

    const existingMeta = (row.oauthMeta ?? {}) as Record<string, unknown>;
    const updatedMeta = {
      ...existingMeta,
      expires_at: newTokens.expiresAt,
      scopes: newTokens.scopes,
      last_refresh_at: new Date().toISOString(),
      refresh_failures: 0,
    };

    let casSuccess = false;

    await withConfigTransaction(
      this.db,
      {
        action: 'oauth_refreshed',
        actor: 'oauth_refresher',
        targetType: 'provider_account',
        targetId: row.id,
        details: {
          provider: row.provider,
          credRev: row.credRev + 1,
        },
      },
      async (tx) => {
        const [updated] = await tx
          .update(providerAccounts)
          .set({
            credentialsEnc: encrypted,
            credRev: row.credRev + 1,
            oauthMeta: updatedMeta,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(providerAccounts.id, row.id),
              eq(providerAccounts.credRev, row.credRev),
            ),
          )
          .returning();

        if (updated) {
          casSuccess = true;
        }
      },
    );

    if (!casSuccess) {
      logger.warn(
        { accountId, expectedRev: row.credRev },
        'CAS conflict during OAuth refresh: newer credentials present, discarding refresh',
      );
      return;
    }

    // 4. THEN patch snapshot with new access token and expiry (Rule R-60: refresh token excluded)
    this.consecutiveFailures.delete(accountId);
    this.snapshotManager.patchAccountCredentials(
      accountId,
      newTokens.accessToken,
      newTokens.expiresAt,
      'healthy',
    );

    logger.info({ accountId, provider: row.provider }, 'OAuth token refreshed successfully');
  }

  private async handleRefreshError(
    accountId: string,
    provider: string,
    err: unknown,
  ): Promise<void> {
    const errorMsg = (err as Error).message ?? 'Unknown error';
    logger.warn({ accountId, provider, error: errorMsg }, 'OAuth refresh call failed');

    // If invalid_grant / revoked, immediately transition to needs_reauth (Rule §5.7)
    if (
      (err instanceof OAuthError && err.message === 'invalid_grant') ||
      errorMsg.includes('invalid_grant') ||
      errorMsg.includes('revoked')
    ) {
      await this.markNeedsReauth(accountId, provider, 'invalid_grant');
      return;
    }

    // Otherwise increment failure counter
    const failures = (this.consecutiveFailures.get(accountId) ?? 0) + 1;
    this.consecutiveFailures.set(accountId, failures);

    if (failures >= 5) {
      logger.error(
        { accountId, provider, failures },
        'Account exceeded 5 consecutive refresh failures, setting needs_reauth',
      );
      await this.markNeedsReauth(accountId, provider, '5 consecutive refresh failures');
    }
  }

  private async markNeedsReauth(
    accountId: string,
    provider: string,
    reason: string,
  ): Promise<void> {
    this.consecutiveFailures.delete(accountId);

    await withConfigTransaction(
      this.db,
      {
        action: 'oauth_needs_reauth',
        actor: 'oauth_refresher',
        targetType: 'provider_account',
        targetId: accountId,
        details: { provider, reason },
      },
      async (tx) => {
        await tx
          .update(providerAccounts)
          .set({
            status: 'needs_reauth',
            lastErrorCategory: 'needs_reauth',
            updatedAt: new Date(),
          })
          .where(eq(providerAccounts.id, accountId));
      },
    );

    this.snapshotManager.updateAccountStatus(accountId, 'needs_reauth');
    logger.warn({ accountId, provider, reason }, 'OAuth account transitioned to needs_reauth');
  }
}
