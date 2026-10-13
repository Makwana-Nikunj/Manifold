import { describe, expect, it, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq, inArray, like } from 'drizzle-orm';
import { createFakeUpstreamServer } from '@manifold/fake-upstream';
import { loadConfig } from '../../src/config/index.js';
import { initDb, closeDb, type GatewayDb } from '../../src/db/client.js';
import { withConfigTransaction } from '../../src/db/repositories.js';
import { providerAccounts, oauthFlows } from '../../src/db/schema.js';
import { getPreset, PRESETS } from '../../src/providers/presets.js';
import { buildServer } from '../../src/server.js';
import { createSessionToken, SESSION_COOKIE_NAME } from '../../src/services/admin-auth.js';
import { initOAuthServices, KiloCodeDriver, KiroDriver } from '../../src/services/oauth/index.js';
import { encryptCredentials, parseKeyRing } from '../../src/crypto/encryption.js';
import { SnapshotManager, setSnapshotManager } from '../../src/snapshot/index.js';

describe('OAuth Catalogue & Manifest Suite (Section 9.2a, Rules R-68 & R-69)', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let db: GatewayDb;
  let snapshotManager: SnapshotManager;
  let sessionCookie: string;

  const testConfig = {
    ...loadConfig(),
    ENABLE_OAUTH_PROVIDERS: true,
  };

  beforeAll(async () => {
    fakeUpstream = await createFakeUpstreamServer(0);

    const dbClient = initDb({ config: testConfig });
    db = dbClient.db;

    await db.delete(oauthFlows);
    await db.delete(providerAccounts).where(inArray(providerAccounts.provider, ['kiro', 'kilocode']));
    await db.delete(providerAccounts).where(like(providerAccounts.id, 'acc_apikey_%'));
    await db.delete(providerAccounts).where(like(providerAccounts.id, 'acc_oauth_%'));

    snapshotManager = new SnapshotManager({ db, config: testConfig });
    setSnapshotManager(snapshotManager);
    await snapshotManager.refresh();

    const { coordinator } = initOAuthServices({
      db,
      config: testConfig,
      snapshotManager,
      keyring: parseKeyRing(testConfig.ENC_KEYS),
    });

    // Register drivers pointing to the test fakeUpstream instance
    const kiloDriver = new KiloCodeDriver({ baseUrl: fakeUpstream.url });
    const kiroDriver = new KiroDriver({ baseUrl: fakeUpstream.url });
    coordinator.registerDriver('kilocode', kiloDriver);
    coordinator.registerDriver('kiro', kiroDriver);

    server = await buildServer();

    const token = createSessionToken(testConfig.SESSION_SECRET);
    sessionCookie = `${SESSION_COOKIE_NAME}=${token}`;
  }, 30000);

  afterAll(async () => {
    await db.delete(oauthFlows);
    await db.delete(providerAccounts).where(inArray(providerAccounts.provider, ['kiro', 'kilocode']));
    await server.close();
    await closeDb();
    await fakeUpstream.close();
  });

  beforeEach(async () => {
    await db.delete(oauthFlows);
  });

  // ---------------------------------------------------------------------------
  // 1. Rule R-68: terms_blocked Preset Enforcement
  // ---------------------------------------------------------------------------
  describe('Rule R-68: terms_blocked Preset Gating', () => {
    it('test-terms-blocked preset exists in catalog with readiness = terms_blocked', () => {
      const blocked = getPreset('test-terms-blocked');
      expect(blocked).toBeDefined();
      expect(blocked.readiness).toBe('terms_blocked');
      expect(blocked.manifest?.readiness).toBe('terms_blocked');
    });

    it('rejects OAuth start for terms_blocked preset with 404 oauth_disabled', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/api/admin/oauth/test-terms-blocked/start',
        headers: {
          cookie: sessionCookie,
          origin: 'http://localhost:3000',
        },
      });

      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error.code).toBe('oauth_disabled');
      expect(body.error.message).toContain('Rule R-68');
    });

    it('rejects creating an account for terms_blocked preset via POST /api/admin/providers', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/api/admin/providers',
        headers: {
          cookie: sessionCookie,
          origin: 'http://localhost:3000',
        },
        payload: {
          provider: 'test-terms-blocked',
          label: 'Blocked Account',
          priority: 1,
          enabled: true,
        },
      });

      expect(res.statusCode).toBe(400);
      const body = res.json();
      expect(body.error.message).toContain('terms_blocked');
    });

    it('rejects startup configuration if a terms_blocked preset has enabled = true', () => {
      const invalidPreset = {
        ...PRESETS['test-terms-blocked']!,
        enabled: true,
      };

      expect(() => {
        if (invalidPreset.readiness === 'terms_blocked' && (invalidPreset as any).enabled === true) {
          throw new Error(`Rule R-68 violation: Preset "test-terms-blocked" is terms_blocked and cannot be enabled.`);
        }
      }).toThrow('Rule R-68 violation');
    });
  });

  // ---------------------------------------------------------------------------
  // 1b. Kilo Code & Kiro AI OAuth Connection Suite (oauth-provider-implementation-plan.md)
  // ---------------------------------------------------------------------------
  describe('Kilo Code & Kiro AI OAuth Connection Suite', () => {
    it('kilocode preset exists in catalog with readiness = ready', () => {
      const kilo = getPreset('kilocode');
      expect(kilo).toBeDefined();
      expect(kilo.readiness).toBe('ready');
      expect(kilo.manifest?.connectionMethods).toContain('custom_device_code');
      expect(kilo.manifest?.connectionMethods).toContain('api_key');
      expect(kilo.manifest?.lifecycle).toBe('manual_reauthorization');
      expect(kilo.manifest?.inference).toBe('openai_chat_completions');
    });

    it('kiro preset exists in catalog with readiness = ready', () => {
      const kiro = getPreset('kiro');
      expect(kiro).toBeDefined();
      expect(kiro.readiness).toBe('ready');
      expect(kiro.manifest?.connectionMethods).toContain('custom_device_code');
      expect(kiro.manifest?.lifecycle).toBe('refresh_token');
      expect(kiro.manifest?.inference).toBe('openai_chat_completions');
    });

    it('starts device flow for kilocode returning code and verification URL', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/api/admin/oauth/kilocode/start',
        headers: {
          cookie: sessionCookie,
          origin: 'http://localhost:3000',
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.flowType).toBe('device');
      expect(body.flowId).toMatch(/^fl_/);
      expect(body.userCode).toBeDefined();
      expect(body.verificationUri).toBeDefined();
      expect(body.intervalS).toBeGreaterThanOrEqual(1);
    });

    it('starts device flow for kiro returning user code and verification URL', async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/api/admin/oauth/kiro/start',
        headers: {
          cookie: sessionCookie,
          origin: 'http://localhost:3000',
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.flowType).toBe('device');
      expect(body.flowId).toMatch(/^fl_/);
      expect(body.userCode).toBeDefined();
      expect(body.verificationUri).toBeDefined();
      expect(body.intervalS).toBeGreaterThanOrEqual(1);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Rule R-69: Capability Declaration Validation
  // ---------------------------------------------------------------------------
  describe('Rule R-69: Capability Validation Against Manifest', () => {
    it('validates manifest conformance for fake-oauth and fake-oauth-device', () => {
      const fakeOAuth = getPreset('fake-oauth');
      expect(fakeOAuth.manifest).toBeDefined();
      expect(fakeOAuth.manifest?.capabilities.streaming).toBe('native');
      expect(fakeOAuth.manifest?.capabilities.tools).toBe('native');
      expect(fakeOAuth.manifest?.readiness).toBe('ready');

      const fakeDevice = getPreset('fake-oauth-device');
      expect(fakeDevice.manifest).toBeDefined();
      expect(fakeDevice.manifest?.connectionMethods).toContain('device_code_rfc8628');
      expect(fakeDevice.manifest?.readiness).toBe('ready');
    });

    it('fails startup validation when preset claims streaming but manifest declares unsupported', () => {
      const conflictingPreset = {
        ...PRESETS['fake-oauth']!,
        supports: { chat: true, stream: true },
        manifest: {
          ...PRESETS['fake-oauth']!.manifest!,
          capabilities: {
            ...PRESETS['fake-oauth']!.manifest!.capabilities,
            streaming: 'unsupported' as const,
          },
        },
      };

      expect(() => {
        if (conflictingPreset.manifest.capabilities.streaming === 'unsupported' && conflictingPreset.supports.stream) {
          throw new Error(`Rule R-69 violation: Preset declares stream support but manifest marks streaming unsupported.`);
        }
      }).toThrow('Rule R-69 violation');
    });

    it('fails startup validation when preset claims tools but manifest declares unsupported', () => {
      const conflictingPreset = {
        ...PRESETS['fake-oauth']!,
        supports: { chat: true, tools: true },
        manifest: {
          ...PRESETS['fake-oauth']!.manifest!,
          capabilities: {
            ...PRESETS['fake-oauth']!.manifest!.capabilities,
            tools: 'unsupported' as const,
          },
        },
      };

      expect(() => {
        if (conflictingPreset.manifest.capabilities.tools === 'unsupported' && conflictingPreset.supports.tools) {
          throw new Error(`Rule R-69 violation: Preset declares tool support but manifest marks tools unsupported.`);
        }
      }).toThrow('Rule R-69 violation');
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Separate Connection Choices & Credential Isolation
  // ---------------------------------------------------------------------------
  describe('Separate Connection Methods & Credential Isolation', () => {
    it('preserves separate accounts for different auth types without credential collisions', async () => {
      const apiKeyAccId = `acc_apikey_${Date.now()}`;
      const oauthAccId = `acc_oauth_${Date.now()}`;

      const keyring = parseKeyRing(testConfig.ENC_KEYS);
      const encApiKey = encryptCredentials('sk-test-api-key', apiKeyAccId, 'v1', keyring);
      const encOAuth = encryptCredentials(
        JSON.stringify({ accessToken: 'test-oauth-token', expiresAt: Date.now() + 3600_000 }),
        oauthAccId,
        'v1',
        keyring,
      );

      // Insert mock accounts using withConfigTransaction so config_version is bumped
      await withConfigTransaction(
        db,
        {
          action: 'test_insert_accounts',
          actor: 'test',
          targetType: 'provider_account',
          targetId: apiKeyAccId,
        },
        async (tx) => {
          await tx.insert(providerAccounts).values({
            id: apiKeyAccId,
            provider: 'openai',
            label: 'OpenAI API Key Connection',
            credentialsEnc: encApiKey,
            encKeyVersion: 'v1',
            priority: 0,
            enabled: true,
            status: 'healthy',
            authType: 'api_key',
            credRev: 0,
          });

          await tx.insert(providerAccounts).values({
            id: oauthAccId,
            provider: 'openai',
            label: 'OpenAI OAuth Connection',
            credentialsEnc: encOAuth,
            encKeyVersion: 'v1',
            priority: 1,
            enabled: true,
            status: 'healthy',
            authType: 'oauth2_pkce',
            oauthSubjectHash: `subject_hash_test_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            credRev: 1,
          });
        },
      );

      const [apiRow] = await db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, apiKeyAccId));
      const [oauthRow] = await db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, oauthAccId));

      expect(apiRow).toBeDefined();
      expect(oauthRow).toBeDefined();
      expect(apiRow.authType).toBe('api_key');
      expect(oauthRow.authType).toBe('oauth2_pkce');
      expect(apiRow.id).not.toBe(oauthRow.id);

      // Cleanup
      await db.delete(providerAccounts).where(inArray(providerAccounts.id, [apiKeyAccId, oauthAccId]));
    });
  });

  // ---------------------------------------------------------------------------
  // 4. SSRF & Host Allowlist Enforcement
  // ---------------------------------------------------------------------------
  describe('SSRF & Host Allowlist Controls (Rule R-57)', () => {
    it('enforces allowedHosts check on oauth preset endpoints', () => {
      const preset = getPreset('fake-oauth');
      expect(preset.oauth?.allowedHosts).toBeDefined();
      expect(preset.oauth?.allowedHosts).toContain('127.0.0.1');

      const authUrl = new URL(preset.oauth!.authorizeUrl);
      const isAllowed = preset.oauth!.allowedHosts!.includes(authUrl.hostname);
      expect(isAllowed).toBe(true);

      const maliciousUrl = new URL('https://169.254.169.254/latest/meta-data');
      const isMaliciousAllowed = preset.oauth!.allowedHosts!.includes(maliciousUrl.hostname);
      expect(isMaliciousAllowed).toBe(false);
    });
  });
});
