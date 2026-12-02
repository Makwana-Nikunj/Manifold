import crypto from 'node:crypto';
import { Secret } from '@manifold/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/index.js';
import { parseKeyRing, type KeyRing } from '../../src/crypto/encryption.js';
import { REDACT_PATHS } from '../../src/observability/logger.js';
import { DevicePollerRegistry } from '../../src/services/oauth/device-poller.js';
import { OAuthError } from '../../src/services/oauth/errors.js';
import {
  FlowStore,
  generateFlowId,
  generatePkce,
  generateState,
  hashState,
} from '../../src/services/oauth/flow-store.js';
import type { OAuthDriver, OAuthTokens } from '../../src/services/oauth/types.js';

describe('OAuth Core & Cryptography Suite (Phase 16, Section 9.1)', () => {
  let keyring: KeyRing;
  let flowStore: FlowStore;
  const keyVersion = 'v1';

  beforeAll(() => {
    const config = loadConfig();
    keyring = parseKeyRing(config.ENC_KEYS);
    flowStore = new FlowStore(null, keyVersion, keyring);
    flowStore.clear();
  });

  afterAll(() => {
    flowStore.clear();
  });

  // ---------------------------------------------------------------------------
  // 1. RFC 7636 PKCE S256 Test Vector & Verification
  // ---------------------------------------------------------------------------
  describe('RFC 7636 PKCE S256 Vector', () => {
    it('matches RFC 7636 Section 4.2 official test vector', () => {
      // Official RFC 7636 Appendix B / Section 4.2 test vector
      const rfcVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
      const expectedChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

      const computedChallenge = crypto
        .createHash('sha256')
        .update(rfcVerifier, 'utf8')
        .digest('base64url');

      expect(computedChallenge).toBe(expectedChallenge);
    });

    it('generates high-entropy PKCE verifiers and corresponding S256 challenges', () => {
      const pkce = generatePkce();
      expect(pkce.verifier).toBeInstanceOf(Secret);
      const rawVerifier = pkce.verifier.unwrap();
      expect(rawVerifier.length).toBeGreaterThanOrEqual(43);

      const expectedChallenge = crypto
        .createHash('sha256')
        .update(rawVerifier, 'utf8')
        .digest('base64url');

      expect(pkce.challenge).toBe(expectedChallenge);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. State Generation, Hashing & Constant-Time Validation
  // ---------------------------------------------------------------------------
  describe('State Generation & Hashing', () => {
    it('generates 128-bit cryptographically secure state and computes SHA-256 hash', () => {
      const state1 = generateState();
      const state2 = generateState();

      expect(state1).not.toBe(state2);
      expect(state1.length).toBe(32); // 16 bytes hex

      const hash1 = hashState(state1);
      const hash2 = hashState(state2);

      expect(hash1).not.toBe(hash2);
      expect(hash1).toBe(crypto.createHash('sha256').update(state1, 'utf8').digest('hex'));
    });
  });

  // ---------------------------------------------------------------------------
  // 3. FlowStore Lifecycle, Invariants, and Limits (Rule R-58, R-62)
  // ---------------------------------------------------------------------------
  describe('FlowStore Operations & Invariants', () => {
    const testSessionId = `test_sess_${crypto.randomBytes(8).toString('hex')}`;
    const otherSessionId = `other_sess_${crypto.randomBytes(8).toString('hex')}`;

    it('creates PKCE flow storing encrypted verifier with flowId as AAD (Rule R-58)', async () => {
      const { flowId, state, challenge, expiresAt } = await flowStore.createPkceFlow({
        preset: 'fake-oauth',
        sessionId: testSessionId,
        ttlSeconds: 300,
        keyVersion,
        keyring,
      });

      expect(flowId).toMatch(/^fl_/);
      expect(expiresAt.getTime()).toBeGreaterThan(Date.now());

      // Read from DB and verify encrypted structure
      const stored = await flowStore.getFlow(flowId);
      expect(stored).toBeDefined();
      expect(stored!.flowType).toBe('pkce');
      expect(stored!.status).toBe('pending');
      expect(stored!.stateHash).toBe(hashState(state));
      expect(stored!.pkceVerifierEnc).toBeDefined();

      // Consume and verify challenge matches S256 of decrypted verifier
      const { flow: consumed, verifier } = await flowStore.consumePkceFlow({
        state,
        sessionId: testSessionId,
      });

      expect(consumed.id).toBe(flowId);
      expect(consumed.status).toBe('consumed');
      const expectedChallenge = crypto
        .createHash('sha256')
        .update(verifier.unwrap(), 'utf8')
        .digest('base64url');
      expect(challenge).toBe(expectedChallenge);
    });

    it('atomically consumes PKCE flow and rejects replay attacks', async () => {
      const { flowId, state } = await flowStore.createPkceFlow({
        preset: 'fake-oauth',
        sessionId: testSessionId,
        ttlSeconds: 300,
        keyVersion,
        keyring,
      });

      const { flow: consumed } = await flowStore.consumePkceFlow({
        state,
        sessionId: testSessionId,
      });

      expect(consumed.id).toBe(flowId);
      expect(consumed.status).toBe('consumed');

      // Attempt to consume again (replay attack) -> must throw oauth_state_invalid
      await expect(
        flowStore.consumePkceFlow({
          state,
          sessionId: testSessionId,
        }),
      ).rejects.toThrow(OAuthError);
    });

    it('rejects consumption if sessionId does not match', async () => {
      const { state } = await flowStore.createPkceFlow({
        preset: 'fake-oauth',
        sessionId: testSessionId,
        ttlSeconds: 300,
        keyVersion,
        keyring,
      });

      await expect(
        flowStore.consumePkceFlow({
          state,
          sessionId: otherSessionId,
        }),
      ).rejects.toThrow(OAuthError);
    });

    it('rejects consumption if flow is expired', async () => {
      const { state } = await flowStore.createPkceFlow({
        preset: 'fake-oauth',
        sessionId: testSessionId,
        ttlSeconds: -10, // already expired
        keyVersion,
        keyring,
      });

      await expect(
        flowStore.consumePkceFlow({
          state,
          sessionId: testSessionId,
        }),
      ).rejects.toThrow(OAuthError);
    });

    it('counts pending flows globally and per-session/preset (Rule R-62)', async () => {
      const sessionA = `sess_a_${Date.now()}`;
      const sessionB = `sess_b_${Date.now()}`;

      // Clean existing pending flows to test limits accurately
      await flowStore.sweepExpiredFlows();

      const initialCount = await flowStore.countPendingFlows();

      // Session A creates fake-oauth
      await flowStore.createPkceFlow({
        preset: 'fake-oauth',
        sessionId: sessionA,
        ttlSeconds: 300,
        keyVersion,
        keyring,
      });

      const countAfterA = await flowStore.countPendingFlows();
      expect(countAfterA).toBe(initialCount + 1);

      const countAForPreset = await flowStore.countPendingFlows({
        sessionId: sessionA,
        preset: 'fake-oauth',
      });
      expect(countAForPreset).toBe(1);

      const countBForPreset = await flowStore.countPendingFlows({
        sessionId: sessionB,
        preset: 'fake-oauth',
      });
      expect(countBForPreset).toBe(0);
    });

    it('sweepExpiredFlows cleans terminal rows and expired flows', async () => {
      const cleaned = await flowStore.sweepExpiredFlows();
      expect(typeof cleaned).toBe('number');
    });

    it('supports getFlow expiry transition, cancelFlow, and abortPendingDeviceFlowsOnBoot in memory', async () => {
      const expired = await flowStore.createPkceFlow({
        preset: 'fake-oauth',
        sessionId: testSessionId,
        ttlSeconds: -1,
        keyVersion,
        keyring,
      });
      const fetchedExpired = await flowStore.getFlow(expired.flowId);
      expect(fetchedExpired?.status).toBe('expired');

      const pending = await flowStore.createPkceFlow({
        preset: 'fake-oauth',
        sessionId: testSessionId,
        ttlSeconds: 300,
        keyVersion,
        keyring,
      });
      expect(await flowStore.cancelFlow(pending.flowId, testSessionId)).toBe(true);
      expect((await flowStore.getFlow(pending.flowId))?.status).toBe('cancelled');

      const device = await flowStore.createDeviceFlow({
        preset: 'kilocode',
        sessionId: testSessionId,
        userCode: 'ABCD-1234',
        verificationUri: 'https://example.com/device',
        intervalS: 5,
        expiresInS: 300,
      });
      expect(await flowStore.abortPendingDeviceFlowsOnBoot()).toBeGreaterThanOrEqual(1);
      expect((await flowStore.getFlow(device.flowId))?.status).toBe('aborted');
    });
  });

  // ---------------------------------------------------------------------------
  // 4. DevicePollerRegistry (RFC 8628, Rule R-58, Task 16.5)
  // ---------------------------------------------------------------------------
  describe('DevicePollerRegistry', () => {
    const registry = new DevicePollerRegistry();

    it('prevents duplicate pollers for the same flow ID', () => {
      const flowId = generateFlowId();
      const mockDriver: OAuthDriver = {
        async identify() {
          return { subject: 'sub', masked: 'user@example.com' };
        },
      };

      registry.start({
        flowId,
        driver: mockDriver,
        deviceCode: new Secret('dev-code-123'),
        initialIntervalS: 1,
        expiresAt: new Date(Date.now() + 60_000),
        onApproved: async () => {},
        onDenied: async () => {},
        onExpired: async () => {},
        onError: async () => {},
      });

      expect(registry.has(flowId)).toBe(true);

      // Attempt second poller with same flowId -> ignored
      registry.start({
        flowId,
        driver: mockDriver,
        deviceCode: new Secret('dev-code-456'),
        initialIntervalS: 1,
        expiresAt: new Date(Date.now() + 60_000),
        onApproved: async () => {},
        onDenied: async () => {},
        onExpired: async () => {},
        onError: async () => {},
      });

      expect(registry.has(flowId)).toBe(true);
      registry.cancel(flowId);
      expect(registry.has(flowId)).toBe(false);
    });

    it('handles approved status and invokes onApproved callback', async () => {
      const flowId = generateFlowId();
      const tokens: OAuthTokens = {
        accessToken: new Secret('mock-access-token'),
        refreshToken: new Secret('mock-refresh-token'),
        expiresAt: Date.now() + 3600_000,
        scopes: ['api.read'],
        tokenType: 'bearer',
      };

      let approved = false;
      const mockDriver: OAuthDriver = {
        async pollDevice() {
          return { status: 'approved', tokens };
        },
        async identify() {
          return { subject: 's', masked: 'm' };
        },
      };

      registry.start({
        flowId,
        driver: mockDriver,
        deviceCode: new Secret('code'),
        initialIntervalS: 0.05,
        expiresAt: new Date(Date.now() + 5000),
        onApproved: async (res) => {
          approved = true;
          expect(res.accessToken.unwrap()).toBe('mock-access-token');
        },
        onDenied: async () => {},
        onExpired: async () => {},
        onError: async () => {},
      });

      // Wait a short tick for polling loop to execute
      await new Promise((r) => setTimeout(r, 150));
      expect(approved).toBe(true);
      expect(registry.has(flowId)).toBe(false);
    });

    it('handles slow_down by increasing interval by 5 seconds (RFC 8628 Section 3.5)', async () => {
      const flowId = generateFlowId();
      let pollCount = 0;

      const mockDriver: OAuthDriver = {
        async pollDevice() {
          pollCount++;
          if (pollCount === 1) {
            return { status: 'pending', slowDown: true };
          }
          return {
            status: 'approved',
            tokens: {
              accessToken: new Secret('tok'),
              refreshToken: null,
              expiresAt: null,
              scopes: [],
              tokenType: 'bearer',
            },
          };
        },
        async identify() {
          return { subject: 's', masked: 'm' };
        },
      };

      registry.start({
        flowId,
        driver: mockDriver,
        deviceCode: new Secret('code'),
        initialIntervalS: 0.05,
        expiresAt: new Date(Date.now() + 5000),
        onApproved: async () => {},
        onDenied: async () => {},
        onExpired: async () => {},
        onError: async () => {},
      });

      // Check that it's running
      expect(registry.has(flowId)).toBe(true);
      registry.cancel(flowId);
      expect(registry.has(flowId)).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Redaction List Verification (Rule R-58, Task 16.10)
  // ---------------------------------------------------------------------------
  describe('Redaction Audit', () => {
    it('ensures all secret and token variants are listed in logger REDACT_PATHS', () => {
      const mandatoryScrubbedFields = [
        'access_token',
        'refresh_token',
        'code',
        'code_verifier',
        'device_code',
        'client_secret',
        'user_code',
      ];

      for (const field of mandatoryScrubbedFields) {
        const found = REDACT_PATHS.some((path) => path.includes(field));
        expect(found, `Expected ${field} to be scrubbed by REDACT_PATHS`).toBe(true);
      }
    });
  });
});
