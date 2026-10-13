import crypto from 'node:crypto';
import { Secret } from '@manifold/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/index.js';
import {
  decryptCredentials,
  encryptCredentials,
  parseKeyRing,
  type KeyRing,
} from '../../src/crypto/encryption.js';
import { closeDb, initDb, type GatewayDb } from '../../src/db/client.js';
import { withConfigTransaction } from '../../src/db/repositories.js';
import { oauthFlows, providerAccounts } from '../../src/db/schema.js';
import { serializeOAuthCredentials } from '../../src/services/credentials/oauth-strategy.js';
import { HealthState } from '../../src/services/health-state.js';
import { OAuthCoordinator, computeOAuthSubjectHash } from '../../src/services/oauth/coordinator.js';
import { OAuthError } from '../../src/services/oauth/errors.js';
import { FlowStore } from '../../src/services/oauth/flow-store.js';
import { OAuthRefresher } from '../../src/services/oauth/refresher.js';
import type { OAuthDriver, OAuthTokens } from '../../src/services/oauth/types.js';
import { planRoute } from '../../src/services/planner.js';
import { SnapshotManager, type ConfigSnapshot, type DecryptedAccount } from '../../src/snapshot/manager.js';

describe('OAuth Refresher, CAS & Concurrency Suite (Phase 17, Section 9.1)', () => {
  let db: GatewayDb;
  let keyring: KeyRing;
  let snapshotManager: SnapshotManager;
  let coordinator: OAuthCoordinator;
  let refresher: OAuthRefresher;
  let flowStore: FlowStore;
  const config = { ...loadConfig(), ENABLE_OAUTH_PROVIDERS: true };
  const keyVersion = 'v1';

  beforeAll(async () => {
    const dbClient = initDb({ config });
    db = dbClient.db;
    keyring = parseKeyRing(config.ENC_KEYS);
    snapshotManager = new SnapshotManager({ db, config });
    flowStore = new FlowStore(db, keyVersion, keyring);
    coordinator = new OAuthCoordinator(db, config, keyring, flowStore, snapshotManager);
    refresher = new OAuthRefresher(db, config, keyring, coordinator, snapshotManager);

    // Clean up any stale fake-oauth rows from prior aborted test runs
    await db.delete(oauthFlows);
    await db.delete(providerAccounts).where(eq(providerAccounts.provider, 'fake-oauth'));
    await snapshotManager.refresh();
  });

  afterAll(async () => {
    refresher.stop();
    await db.delete(oauthFlows);
    await closeDb();
  });

  // Helper to insert a mock OAuth provider account
  async function createTestOAuthAccount(params: {
    id: string;
    provider: string;
    subject: string;
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    credRev?: number;
    status?: 'healthy' | 'needs_reauth';
  }): Promise<void> {
    const tokens: OAuthTokens = {
      accessToken: new Secret(params.accessToken),
      refreshToken: new Secret(params.refreshToken),
      expiresAt: params.expiresAt,
      scopes: ['api.read'],
      tokenType: 'bearer',
    };
    const serialized = serializeOAuthCredentials(tokens);
    const encrypted = encryptCredentials(serialized, params.id, keyVersion, keyring);
    const uniqueSubject = `user_${params.id}_${params.subject}`;
    const subjectHash = computeOAuthSubjectHash(params.provider, uniqueSubject);

    await withConfigTransaction(
      db,
      {
        action: 'create_test_account',
        actor: 'test',
        targetType: 'provider_account',
        targetId: params.id,
      },
      async (tx) => {
        await tx.insert(providerAccounts).values({
          id: params.id,
          provider: params.provider,
          label: `Test ${params.id}`,
          authType: 'oauth2_pkce',
          credentialsEnc: encrypted,
          encKeyVersion: keyVersion,
          credRev: params.credRev ?? 0,
          oauthSubjectHash: subjectHash,
          status: params.status ?? 'healthy',
          enabled: true,
          priority: 1,
          oauthMeta: {
            expires_at: params.expiresAt,
            scopes: ['api.read'],
            masked_identity: `${params.subject.slice(0, 3)}***`,
          },
        });
      },
    );

    await snapshotManager.refresh();
  }

  // Helper to clean up test accounts
  async function cleanupAccount(id: string): Promise<void> {
    await withConfigTransaction(
      db,
      { action: 'cleanup', actor: 'test', targetType: 'provider_account', targetId: id },
      async (tx) => {
        await tx.delete(providerAccounts).where(eq(providerAccounts.id, id));
      },
    );
    await snapshotManager.refresh();
  }

  // ---------------------------------------------------------------------------
  // 1. Single-Flight Promise Deduplication (§5.7, Task 17.2)
  // ---------------------------------------------------------------------------
  describe('Single-Flight In-Process Promise Deduplication', () => {
    it('deduplicates concurrent refresh calls for the same account into a single execution', async () => {
      const accountId = `acc_dedup_${Date.now()}`;
      let refreshCallCount = 0;

      const mockDriver: OAuthDriver = {
        async refresh({ tokens }) {
          refreshCallCount++;
          // Simulate latency
          await new Promise((r) => setTimeout(r, 60));
          return {
            accessToken: new Secret('new-access-token'),
            refreshToken: tokens.refreshToken,
            expiresAt: Date.now() + 3600_000,
            scopes: ['api.read'],
            tokenType: 'bearer',
          };
        },
        async identify() {
          return { subject: 'sub', masked: 's***' };
        },
      };

      coordinator.registerDriver('fake-oauth', mockDriver);

      await createTestOAuthAccount({
        id: accountId,
        provider: 'fake-oauth',
        subject: 'user-dedup',
        accessToken: 'initial-access',
        refreshToken: 'initial-refresh',
        expiresAt: Date.now() + 60_000,
      });

      // Fire 5 concurrent refresh requests
      const promises = Array.from({ length: 5 }, () =>
        refresher.refreshAccountSingleFlight(accountId),
      );

      await Promise.all(promises);

      // Must have invoked driver.refresh exactly once
      expect(refreshCallCount).toBe(1);

      // Verify that snapshot has the updated token
      const snap = snapshotManager.getSnapshot()!;
      const acc = snap.accounts.get(accountId)!;
      expect(acc.credentials.unwrap()).toBe('new-access-token');

      await cleanupAccount(accountId);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Persist-First CAS on cred_rev (Rule R-59, Task 17.2)
  // ---------------------------------------------------------------------------
  describe('Persist-First CAS on cred_rev (Rule R-59)', () => {
    it('increments cred_rev in the database before updating memory snapshot', async () => {
      const accountId = `acc_cas_ok_${Date.now()}`;

      const mockDriver: OAuthDriver = {
        async refresh({ tokens }) {
          return {
            accessToken: new Secret('cas-access-1'),
            refreshToken: tokens.refreshToken,
            expiresAt: Date.now() + 7200_000,
            scopes: ['api.read'],
            tokenType: 'bearer',
          };
        },
        async identify() {
          return { subject: 'sub', masked: 's***' };
        },
      };

      coordinator.registerDriver('fake-oauth', mockDriver);

      await createTestOAuthAccount({
        id: accountId,
        provider: 'fake-oauth',
        subject: 'user-cas',
        accessToken: 'initial-token',
        refreshToken: 'initial-refresh',
        expiresAt: Date.now() + 60_000,
        credRev: 0,
      });

      await refresher.refreshAccountSingleFlight(accountId);

      // Verify DB row cred_rev is now 1
      const [row] = await db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, accountId));
      expect(row.credRev).toBe(1);

      // Verify decrypted credentials in DB
      const decrypted = decryptCredentials(row.credentialsEnc, row.id, row.encKeyVersion, keyring);
      expect(decrypted.unwrap()).toContain('cas-access-1');

      // Verify snapshot holds access token, and does NOT hold refresh token (Rule R-60)
      const snap = snapshotManager.getSnapshot()!;
      const acc = snap.accounts.get(accountId)!;
      expect(acc.credentials.unwrap()).toBe('cas-access-1');
      // Ensure refresh token is absent from snapshot account object
      expect((acc as any).refreshToken).toBeUndefined();

      await cleanupAccount(accountId);
    });

    it('detects CAS conflict and discards stale write if database cred_rev was bumped', async () => {
      const accountId = `acc_cas_conflict_${Date.now()}`;

      const mockDriver: OAuthDriver = {
        async refresh({ tokens }) {
          // While refresh was "running", another process bumped cred_rev in DB!
          await db
            .update(providerAccounts)
            .set({ credRev: 99 })
            .where(eq(providerAccounts.id, accountId));

          return {
            accessToken: new Secret('stale-token'),
            refreshToken: tokens.refreshToken,
            expiresAt: Date.now() + 3600_000,
            scopes: ['api.read'],
            tokenType: 'bearer',
          };
        },
        async identify() {
          return { subject: 'sub', masked: 's***' };
        },
      };

      coordinator.registerDriver('fake-oauth', mockDriver);

      await createTestOAuthAccount({
        id: accountId,
        provider: 'fake-oauth',
        subject: 'user-cas-conflict',
        accessToken: 'initial-token',
        refreshToken: 'initial-refresh',
        expiresAt: Date.now() + 60_000,
        credRev: 0,
      });

      // Execute refresh
      await refresher.refreshAccountSingleFlight(accountId);

      // Verify that stale-token was NOT written to DB
      const [row] = await db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, accountId));
      expect(row.credRev).toBe(99);
      const decrypted = decryptCredentials(row.credentialsEnc, row.id, row.encKeyVersion, keyring);
      expect(decrypted.unwrap()).not.toContain('stale-token');

      // Verify snapshot was NOT patched with stale-token
      const snap = snapshotManager.getSnapshot()!;
      const acc = snap.accounts.get(accountId)!;
      expect(acc.credentials.unwrap()).not.toBe('stale-token');

      await cleanupAccount(accountId);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Status Transitions on Refresh Failure (§5.9, Task 17.3)
  // ---------------------------------------------------------------------------
  describe('Status Transitions on Refresh Failure', () => {
    it('transitions account to needs_reauth on invalid_grant error', async () => {
      const accountId = `acc_invalid_grant_${Date.now()}`;

      const mockDriver: OAuthDriver = {
        async refresh() {
          throw new OAuthError('oauth_provider_error', 'invalid_grant: refresh token expired or revoked');
        },
        async identify() {
          return { subject: 'sub', masked: 's***' };
        },
      };

      coordinator.registerDriver('fake-oauth', mockDriver);

      await createTestOAuthAccount({
        id: accountId,
        provider: 'fake-oauth',
        subject: 'user-invalid-grant',
        accessToken: 'token',
        refreshToken: 'bad-refresh',
        expiresAt: Date.now() + 60_000,
      });

      await refresher.refreshAccountSingleFlight(accountId);

      // Verify DB status is now needs_reauth
      const [row] = await db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, accountId));
      expect(row.status).toBe('needs_reauth');

      // Verify snapshot status is now needs_reauth
      const snap = snapshotManager.getSnapshot()!;
      const acc = snap.accounts.get(accountId)!;
      expect(acc.status).toBe('needs_reauth');

      await cleanupAccount(accountId);
    });

    it('transitions to needs_reauth after 5 consecutive transient refresh failures', async () => {
      const accountId = `acc_5_fails_${Date.now()}`;
      let attempt = 0;

      const mockDriver: OAuthDriver = {
        async refresh() {
          attempt++;
          throw new Error('503 Service Unavailable');
        },
        async identify() {
          return { subject: 'sub', masked: 's***' };
        },
      };

      coordinator.registerDriver('fake-oauth', mockDriver);

      await createTestOAuthAccount({
        id: accountId,
        provider: 'fake-oauth',
        subject: 'user-transient',
        accessToken: 'token',
        refreshToken: 'refresh',
        expiresAt: Date.now() + 60_000,
      });

      // Failures 1 to 4 should keep account healthy
      for (let i = 1; i <= 4; i++) {
        await refresher.refreshAccountSingleFlight(accountId);
        const [row] = await db
          .select()
          .from(providerAccounts)
          .where(eq(providerAccounts.id, accountId));
        expect(row.status).toBe('healthy');
      }

      // 5th failure triggers needs_reauth
      await refresher.refreshAccountSingleFlight(accountId);
      const [row] = await db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, accountId));
      expect(row.status).toBe('needs_reauth');

      await cleanupAccount(accountId);
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Planner Exclusion of needs_reauth (Rule R-61, Task 17.3)
  // ---------------------------------------------------------------------------
  describe('Planner Exclusion of needs_reauth Accounts', () => {
    it('excludes accounts with needs_reauth status from candidate execution list', () => {
      const health = new HealthState();

      const healthyAccount: DecryptedAccount = {
        id: 'acc_healthy',
        provider: 'fake-oauth',
        label: 'Healthy Acc',
        priority: 1,
        enabled: true,
        status: 'healthy',
        authType: 'oauth2_pkce',
        credentials: new Secret('healthy-token'),
        encKeyVersion: 'v1',
        expiresAt: Date.now() + 3600_000,
        lastCheckedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const reauthAccount: DecryptedAccount = {
        id: 'acc_reauth',
        provider: 'fake-oauth',
        label: 'Reauth Acc',
        priority: 0, // lower priority = normally would be picked first!
        enabled: true,
        status: 'needs_reauth',
        authType: 'oauth2_pkce',
        credentials: new Secret('expired-token'),
        encKeyVersion: 'v1',
        expiresAt: Date.now() - 3600_000,
        lastCheckedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const mockSnapshot: ConfigSnapshot = {
        version: 1,
        loadedAt: new Date(),
        stale: false,
        staleSince: null,
        settings: { environment: 'dev' },
        accounts: new Map([
          ['acc_healthy', healthyAccount],
          ['acc_reauth', reauthAccount],
        ]),
        models: new Map([
          [
            'fake-oauth/mock-gpt-4o',
            {
              id: 'm1',
              provider: 'fake-oauth',
              modelId: 'mock-gpt-4o',
              canonicalName: 'fake-oauth/mock-gpt-4o',
              displayName: 'Mock Model',
              enabled: true,
              capabilities: { chat: true, stream: true, tools: true, vision: false, jsonMode: true },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ],
        ]),
        combos: new Map(),
        apiKeys: new Map(),
      };

      const plan = planRoute(
        'fake-oauth/mock-gpt-4o',
        { model: 'mock-gpt-4o', messages: [{ role: 'user', content: 'test' }] },
        mockSnapshot,
        health,
      );

      // Verify that the candidate list only contains the healthy account, NOT the needs_reauth one
      expect(plan.candidates.length).toBe(1);
      expect(plan.candidates[0].account.id).toBe('acc_healthy');
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Reconnect Subject Verification (Rule R-65)
  // ---------------------------------------------------------------------------
  describe('Reconnect Subject Verification (Rule R-65)', () => {
    beforeEach(async () => {
      await db.delete(oauthFlows);
    });

    it('rejects reconnect if the provider returns a different account subject', async () => {
      const accountId = `acc_recon_test_${Date.now()}`;
      const originalSubject = 'user-original@example.com';
      const mismatchedSubject = 'user-imposter@example.com';

      // 1. Create account with original subject
      await createTestOAuthAccount({
        id: accountId,
        provider: 'fake-oauth',
        subject: originalSubject,
        accessToken: 'initial-access',
        refreshToken: 'initial-refresh',
        expiresAt: Date.now() + 3600_000,
      });

      // 2. Mock driver that returns mismatched subject on identify
      const mockDriver: OAuthDriver = {
        buildAuthorizationUrl({ state, challenge, redirectUri }) {
          return `https://example.com/oauth?state=${state}&challenge=${challenge}`;
        },
        async exchangeCode() {
          return {
            accessToken: new Secret('new-access'),
            refreshToken: new Secret('new-refresh'),
            expiresAt: Date.now() + 3600_000,
            scopes: ['api.read'],
            tokenType: 'bearer',
          };
        },
        async identify() {
          return { subject: `user_${accountId}_${mismatchedSubject}`, masked: 'u***@example.com' };
        },
      };

      coordinator.registerDriver('fake-oauth', mockDriver);

      const sessionId = 'test-reconnect-session';

      // 3. Start reconnect flow bound to accountId
      const startResult = await coordinator.startFlow('fake-oauth', sessionId, {
        accountId,
      });

      expect(startResult.flowType).toBe('pkce');
      if (startResult.flowType !== 'pkce') throw new Error('Expected PKCE flow');

      const url = new URL(startResult.authorizationUrl);
      const state = url.searchParams.get('state')!;
      expect(state).toBeDefined();

      // Attempt completePkceFlow: since driver returns mismatchedSubject, it must throw oauth_account_mismatch
      await expect(
        coordinator.completePkceFlow({
          code: 'test-code',
          state,
          sessionId,
        }),
      ).rejects.toThrow('Reconnect returned a different provider account');

      await cleanupAccount(accountId);
    });

    it('rejects connecting a new account when the provider account subject is already connected (Rule R-65)', async () => {
      const existingAccountId = `acc_dup_test_${Date.now()}`;
      const duplicateSubject = `user_dup_${Date.now()}`;

      // 1. Create an existing account with duplicateSubject
      await createTestOAuthAccount({
        id: existingAccountId,
        provider: 'fake-oauth',
        subject: duplicateSubject,
        accessToken: 'initial-access',
        refreshToken: 'initial-refresh',
        expiresAt: Date.now() + 3600_000,
      });

      // 2. Mock driver that returns the same subject on identify
      const mockDriver: OAuthDriver = {
        buildAuthorizationUrl({ state, challenge, redirectUri }) {
          return `https://example.com/oauth?state=${state}&challenge=${challenge}`;
        },
        async exchangeCode() {
          return {
            accessToken: new Secret('new-access'),
            refreshToken: new Secret('new-refresh'),
            expiresAt: Date.now() + 3600_000,
            scopes: ['api.read'],
            tokenType: 'bearer',
          };
        },
        async identify() {
          return { subject: `user_${existingAccountId}_${duplicateSubject}`, masked: 'd***@example.com' };
        },
      };

      coordinator.registerDriver('fake-oauth', mockDriver);

      const sessionId = 'test-dup-session';

      // 3. Start a new connect flow (NOT bound to accountId)
      const startResult = await coordinator.startFlow('fake-oauth', sessionId);
      expect(startResult.flowType).toBe('pkce');
      if (startResult.flowType !== 'pkce') throw new Error('Expected PKCE flow');

      const url = new URL(startResult.authorizationUrl);
      const state = url.searchParams.get('state')!;

      // 4. Attempt to complete flow as a new account -> must throw oauth_duplicate_account
      await expect(
        coordinator.completePkceFlow({
          code: 'test-code',
          state,
          sessionId,
        }),
      ).rejects.toThrow('That provider account is already connected');

      await cleanupAccount(existingAccountId);
    });
  });
});
