import { z } from 'zod';
import { Secret } from '@manifold/shared';
import { OAuthError } from '../errors.js';
import type { OAuthDriver, OAuthTokens } from '../types.js';
import { maskEmail } from './fake-oauth.js';

const KiroDeviceStartResponseSchema = z.object({
  device_code: z.string().min(1).optional(),
  deviceCode: z.string().min(1).optional(),
  user_code: z.string().min(1).optional(),
  userCode: z.string().min(1).optional(),
  verification_uri: z.string().optional(),
  verificationUri: z.string().optional(),
  verificationUriComplete: z.string().optional(),
  expires_in: z.number().int().min(1).optional(),
  expiresIn: z.number().int().min(1).optional(),
  interval: z.number().int().min(1).default(5),
});

const KiroTokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  accessToken: z.string().min(1).optional(),
  token_type: z.string().default('Bearer'),
  expires_in: z.number().int().min(1).optional(),
  expiresIn: z.number().int().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  id_token: z.string().optional(),
  idToken: z.string().optional(),
});

export interface KiroDriverOptions {
  baseUrl?: string;
  region?: string;
  deviceUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
}

/**
 * Driver for Kiro AI (kiro) AWS SSO/OIDC device authorization flow
 * per Section 8 of oauth-provider-implementation-plan.md:
 * - Device start: POST device_authorization endpoint
 * - Polling: POST token endpoint with grant_type = device_code
 * - Normalization: access_token, refresh_token, expires_in
 * - Proactive token refresh via refresh_token
 */
export class KiroDriver implements OAuthDriver {
  private baseUrl: string;
  private region: string;
  private deviceUrl: string;
  private tokenUrl: string;
  private clientId: string;
  private clientSecret?: string;

  constructor(options?: KiroDriverOptions) {
    this.region = options?.region ?? 'us-east-1';
    this.baseUrl = (options?.baseUrl ?? 'https://api.kiro.ai').replace(/\/+$/, '');
    this.deviceUrl = options?.deviceUrl ?? `${this.baseUrl}/oauth/device`;
    this.tokenUrl = options?.tokenUrl ?? `${this.baseUrl}/oauth/token`;
    this.clientId = options?.clientId ?? 'kiro-client-id';
    this.clientSecret = options?.clientSecret;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.replace(/\/+$/, '');
    this.deviceUrl = `${this.baseUrl}/oauth/device`;
    this.tokenUrl = `${this.baseUrl}/oauth/token`;
  }

  async startDevice(p: { signal: AbortSignal }): Promise<{
    deviceCode: Secret;
    userCode: string;
    verificationUri: string;
    expiresInS: number;
    intervalS: number;
  }> {
    const body: Record<string, string> = {
      clientId: this.clientId,
      client_id: this.clientId,
      startUrl: `${this.baseUrl}/start`,
    };
    if (this.clientSecret) {
      body['clientSecret'] = this.clientSecret;
    }

    const res = await fetch(this.deviceUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Kiro device start failed with HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = await res.json().catch(() => null);
    const parsed = KiroDeviceStartResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError(
        'oauth_provider_error',
        `Invalid Kiro device start response: ${JSON.stringify(parsed.error.issues)}`,
      );
    }

    const { data } = parsed;
    const deviceCodeStr = data.device_code ?? data.deviceCode;
    if (!deviceCodeStr) {
      throw new OAuthError('oauth_provider_error', 'Kiro device start response missing deviceCode');
    }

    const userCode = data.user_code ?? data.userCode ?? deviceCodeStr;
    const verificationUri = data.verification_uri ?? data.verificationUri ?? 'https://kiro.ai/device';
    const expiresInS = data.expires_in ?? data.expiresIn ?? 600;

    return {
      deviceCode: new Secret(deviceCodeStr),
      userCode,
      verificationUri,
      expiresInS,
      intervalS: data.interval,
    };
  }

  async pollDevice(p: { deviceCode: Secret; signal: AbortSignal }): Promise<
    | { status: 'pending'; slowDown?: boolean }
    | { status: 'approved'; tokens: OAuthTokens }
    | { status: 'denied' }
    | { status: 'expired' }
  > {
    const body: Record<string, string> = {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: p.deviceCode.unwrap(),
      client_id: this.clientId,
    };
    if (this.clientSecret) {
      body['client_secret'] = this.clientSecret;
    }

    const res = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: p.signal,
      redirect: 'error',
    });

    if (res.status === 400 || res.status === 202) {
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const error = (json['error'] ?? json['status']) as string | undefined;

      if (error === 'authorization_pending' || error === 'pending' || res.status === 202) {
        return { status: 'pending' };
      }
      if (error === 'slow_down') {
        return { status: 'pending', slowDown: true };
      }
      if (error === 'access_denied') {
        return { status: 'denied' };
      }
      if (error === 'expired_token') {
        return { status: 'expired' };
      }

      throw new OAuthError('oauth_provider_error', `Kiro device poll error: ${error ?? 'unknown'}`);
    }

    if (res.status === 403) return { status: 'denied' };
    if (res.status === 410) return { status: 'expired' };

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Kiro device poll failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = KiroTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid token response from Kiro device poll');
    }

    const { data } = parsed;
    const token = data.access_token ?? data.accessToken;
    if (!token) {
      throw new OAuthError('oauth_provider_error', 'Kiro approved token response missing accessToken');
    }

    const refreshToken = data.refresh_token ?? data.refreshToken;
    const expiresIn = data.expires_in ?? data.expiresIn;
    const expiresAt = expiresIn ? Date.now() + expiresIn * 1000 : null;

    return {
      status: 'approved',
      tokens: {
        accessToken: new Secret(token),
        refreshToken: refreshToken ? new Secret(refreshToken) : null,
        expiresAt,
        scopes: ['api.read', 'profile'],
        tokenType: 'bearer',
        providerData: {
          region: this.region,
          idToken: data.id_token ?? data.idToken,
        },
      },
    };
  }

  async refresh(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<OAuthTokens> {
    if (!p.tokens.refreshToken) {
      throw new OAuthError('oauth_provider_error', 'Cannot refresh Kiro token: no refresh token available');
    }

    const body: Record<string, string> = {
      grant_type: 'refresh_token',
      refresh_token: p.tokens.refreshToken.unwrap(),
      client_id: this.clientId,
    };
    if (this.clientSecret) {
      body['client_secret'] = this.clientSecret;
    }

    const res = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Kiro refresh failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = KiroTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid token response from Kiro refresh');
    }

    const { data } = parsed;
    const token = data.access_token ?? data.accessToken;
    if (!token) {
      throw new OAuthError('oauth_provider_error', 'Kiro refresh response missing accessToken');
    }

    const nextRefreshToken = data.refresh_token ?? data.refreshToken ?? p.tokens.refreshToken.unwrap();
    const expiresIn = data.expires_in ?? data.expiresIn;
    const expiresAt = expiresIn ? Date.now() + expiresIn * 1000 : null;

    return {
      accessToken: new Secret(token),
      refreshToken: nextRefreshToken ? new Secret(nextRefreshToken) : null,
      expiresAt,
      scopes: p.tokens.scopes,
      tokenType: 'bearer',
      providerData: p.tokens.providerData,
    };
  }

  async identify(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<{
    subject: string;
    masked: string;
    metadata?: Record<string, unknown>;
  }> {
    // If idToken is present, attempt extracting subject or email:
    const idToken = p.tokens.providerData?.['idToken'] as string | undefined;
    if (idToken) {
      try {
        const parts = idToken.split('.');
        if (parts.length === 3 && parts[1]) {
          const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
          const sub = String(payload['sub'] ?? 'kiro_user');
          const email = typeof payload['email'] === 'string' ? payload['email'] : undefined;
          return {
            subject: sub,
            masked: email ? maskEmail(email) : `kiro:${sub.slice(0, 8)}`,
            metadata: payload,
          };
        }
      } catch {
        // continue
      }
    }

    try {
      const res = await fetch(`${this.baseUrl}/oauth/userinfo`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${p.tokens.accessToken.unwrap()}`,
          Accept: 'application/json',
        },
        signal: p.signal,
        redirect: 'error',
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const sub = String(data['sub'] ?? data['id'] ?? 'kiro_user');
        const email = typeof data['email'] === 'string' ? data['email'] : undefined;
        return {
          subject: sub,
          masked: email ? maskEmail(email) : `kiro:${sub.slice(0, 8)}`,
          metadata: data,
        };
      }
    } catch {
      // Offline fallback
    }

    return {
      subject: 'kiro_default_user',
      masked: 'kiro***@aws.com',
    };
  }
}
