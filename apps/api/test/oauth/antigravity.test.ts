import { describe, expect, it } from 'vitest';
import {
  parseAndValidateAgyToken,
  parseRemoteModeBlob,
  agyAuthToOAuthTokens,
  AgyAuthFileError,
} from '../../src/services/oauth/drivers/antigravity-import.js';
import {
  resolveAntigravityModelAlias,
  getAntigravityInferenceUrl,
  buildAntigravityInferenceUrl,
  buildAntigravityHeaders,
  ANTIGRAVITY_RUNTIME_BASE_URLS,
  ANTIGRAVITY_USER_AGENT,
  ANTIGRAVITY_API_CLIENT_HEADER,
} from '../../src/services/oauth/drivers/antigravity-config.js';
import {
  antigravityDegradedProjectState,
  antigravityPersistStatus,
  antigravityClearDegraded,
} from '../../src/services/oauth/drivers/antigravity-project-gate.js';

describe('Antigravity OAuth & CLI Import Suite', () => {
  describe('parseAndValidateAgyToken', () => {
    it('parses valid nested .token agy file structure', () => {
      const raw = {
        token: {
          access_token: 'ya29.sample_access_token',
          refresh_token: '1//sample_refresh_token',
          token_type: 'Bearer',
          expiry: '2026-12-31T23:59:59.000Z',
        },
        auth_method: 'oauth',
      };

      const result = parseAndValidateAgyToken(raw);
      expect(result.accessToken).toBe('ya29.sample_access_token');
      expect(result.refreshToken).toBe('1//sample_refresh_token');
      expect(result.tokenType).toBe('Bearer');
      expect(result.expiresAt).toBe('2026-12-31T23:59:59.000Z');
      expect(result.authMethod).toBe('oauth');
    });

    it('parses valid flat agy file structure as fallback', () => {
      const raw = {
        access_token: 'ya29.flat_access_token',
        refresh_token: '1//flat_refresh_token',
        expires_at: 1775000000000,
      };

      const result = parseAndValidateAgyToken(raw);
      expect(result.accessToken).toBe('ya29.flat_access_token');
      expect(result.refreshToken).toBe('1//flat_refresh_token');
      expect(result.tokenType).toBe('Bearer');
      expect(result.expiresAt).toBe(new Date(1775000000000).toISOString());
    });

    it('parses unix-seconds expiry correctly', () => {
      const nowSec = Math.floor(Date.now() / 1000) + 3600;
      const raw = {
        token: {
          access_token: 'ya29.access',
          refresh_token: '1//refresh',
          expiry_date: nowSec,
        },
      };

      const result = parseAndValidateAgyToken(raw);
      expect(result.expiresAt).toBe(new Date(nowSec * 1000).toISOString());
    });

    it('throws AgyAuthFileError if access_token is missing', () => {
      const raw = {
        token: {
          refresh_token: '1//refresh',
        },
      };

      expect(() => parseAndValidateAgyToken(raw)).toThrow(AgyAuthFileError);
      expect(() => parseAndValidateAgyToken(raw)).toThrowError(
        /access_token is missing/,
      );
    });

    it('throws AgyAuthFileError if refresh_token is missing', () => {
      const raw = {
        token: {
          access_token: 'ya29.access',
        },
      };

      expect(() => parseAndValidateAgyToken(raw)).toThrow(AgyAuthFileError);
      expect(() => parseAndValidateAgyToken(raw)).toThrowError(
        /refresh_token is missing/,
      );
    });
  });

  describe('parseRemoteModeBlob', () => {
    it('decodes omniroute-cred-v1 base64url payload', () => {
      const payload = {
        token: {
          access_token: 'ya29.remote_access',
          refresh_token: '1//remote_refresh',
          expiry: '2027-01-01T00:00:00.000Z',
        },
      };
      const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const blob = `omniroute-cred-v1.${b64}`;

      const result = parseRemoteModeBlob(blob);
      expect(result.accessToken).toBe('ya29.remote_access');
      expect(result.refreshToken).toBe('1//remote_refresh');
      expect(result.expiresAt).toBe('2027-01-01T00:00:00.000Z');
    });

    it('rejects blobs without the omniroute-cred-v1. prefix', () => {
      expect(() => parseRemoteModeBlob('invalid-prefix.abc')).toThrow(
        AgyAuthFileError,
      );
    });

    it('rejects invalid JSON blobs', () => {
      const b64 = Buffer.from('not-json').toString('base64url');
      expect(() => parseRemoteModeBlob(`omniroute-cred-v1.${b64}`)).toThrow(
        AgyAuthFileError,
      );
    });
  });

  describe('agyAuthToOAuthTokens', () => {
    it('converts enriched agy auth into OAuthTokens', () => {
      const enriched = {
        accessToken: 'ya29.access',
        refreshToken: '1//refresh',
        tokenType: 'Bearer',
        expiresAt: '2026-10-15T00:00:00.000Z',
        authMethod: 'oauth',
        email: 'user@gmail.com',
        projectId: 'project-12345',
        tier: 'tier-pro',
      };

      const tokens = agyAuthToOAuthTokens(enriched);
      expect(tokens.accessToken.unwrap()).toBe('ya29.access');
      expect(tokens.refreshToken?.unwrap()).toBe('1//refresh');
      expect(tokens.expiresAt).toBe(new Date('2026-10-15T00:00:00.000Z').getTime());
      expect(tokens.providerData?.['projectId']).toBe('project-12345');
      expect(tokens.providerData?.['tier']).toBe('tier-pro');
      expect(tokens.providerData?.['authMethod']).toBe('oauth');
      expect(tokens.providerData?.['importedAt']).toBeDefined();
    });
  });

  describe('Antigravity Config & Model Aliases', () => {
    it('resolves model aliases correctly according to OmniRoute mapping', () => {
      expect(resolveAntigravityModelAlias('gemini-3.7-flash')).toBe(
        'gemini-3.7-flash-tiered',
      );
      expect(resolveAntigravityModelAlias('gemini-3.7-flash-high')).toBe(
        'gemini-3.7-flash-tiered',
      );
      expect(resolveAntigravityModelAlias('gemini-3.8-flash')).toBe(
        'gemini-3.8-flash-high',
      );
      expect(resolveAntigravityModelAlias('gemini-3.8-flash-tiered')).toBe(
        'gemini-3.8-flash-high',
      );
      expect(resolveAntigravityModelAlias('gpt-oss-120b')).toBe(
        'gpt-oss-120b-medium',
      );
      expect(resolveAntigravityModelAlias('gemini-3.1-pro-high')).toBe(
        'gemini-pro-agent',
      );
      // Unmapped passes through unchanged
      expect(resolveAntigravityModelAlias('custom-gemini-model')).toBe(
        'custom-gemini-model',
      );
    });

    it('generates correct inference endpoints', () => {
      const nonStreamUrl = getAntigravityInferenceUrl(false);
      expect(nonStreamUrl).toBe(
        'https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent',
      );

      const streamUrl = getAntigravityInferenceUrl(true);
      expect(streamUrl).toBe(
        'https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse',
      );
    });

    it('builds inference headers with required User-Agent and Client ID', () => {
      const headers = buildAntigravityHeaders('test-access-token');
      expect(headers['Authorization']).toBe('Bearer test-access-token');
      expect(headers['User-Agent']).toBe(ANTIGRAVITY_USER_AGENT);
      expect(headers['X-Goog-Api-Client']).toBe(ANTIGRAVITY_API_CLIENT_HEADER);
      expect(headers['Content-Type']).toBe('application/json');
    });
  });

  describe('Antigravity Project Gate', () => {
    it('flags account without projectId as degraded with warning', () => {
      const degraded = antigravityDegradedProjectState('antigravity', {});
      expect(degraded).not.toBeNull();
      expect(degraded?.testStatus).toBe('degraded');
      expect(degraded?.warning).toContain('Google Cloud Code projectId');

      const persisted = antigravityPersistStatus(degraded);
      expect(persisted.status).toBe('degraded');
      expect(persisted.lastTestStatus).toBe('degraded');
      expect(persisted.lastErrorCategory).toBe('antigravity_project_discovery_failed');
    });

    it('flags BYOP accounts with appropriate warning and error code', () => {
      const degraded = antigravityDegradedProjectState('antigravity', {
        requiresManualProject: true,
      });
      expect(degraded).not.toBeNull();
      expect(degraded?.errorCode).toBe('antigravity_byop');
      expect(degraded?.warning).toContain('BYOP');

      const persisted = antigravityPersistStatus(degraded);
      expect(persisted.status).toBe('degraded');
      expect(persisted.lastErrorCategory).toBe('antigravity_byop');
    });

    it('marks account with valid projectId as healthy (null degraded state)', () => {
      const degraded = antigravityDegradedProjectState('antigravity', {
        projectId: 'cloudaicompanion-project-99',
      });
      expect(degraded).toBeNull();

      const persisted = antigravityPersistStatus(degraded);
      expect(persisted.status).toBe('healthy');
      expect(persisted.lastTestStatus).toBeNull();
      expect(persisted.lastErrorCategory).toBeNull();
    });

    it('ignores non-antigravity providers', () => {
      const degraded = antigravityDegradedProjectState('openai', {});
      expect(degraded).toBeNull();
    });

    it('antigravityClearDegraded resets status to healthy', () => {
      const cleared = antigravityClearDegraded();
      expect(cleared.status).toBe('healthy');
      expect(cleared.lastTestStatus).toBeNull();
      expect(cleared.lastErrorCategory).toBeNull();
    });
  });
});
