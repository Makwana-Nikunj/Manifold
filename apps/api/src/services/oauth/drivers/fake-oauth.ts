import { z } from 'zod';
import { Secret } from '@manifold/shared';
import { OAuthError } from '../errors.js';
import type { OAuthDriver, OAuthTokens } from '../types.js';

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().regex(/^bearer$/i),
  expires_in: z.number().int().min(1).max(31536000).optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});

const DeviceStartResponseSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().url(),
  expires_in: z.number().int().min(1).max(3600).default(600),
  interval: z.number().int().min(1).max(60).default(5),
});

const UserInfoResponseSchema = z.object({
  sub: z.string().min(1),
  email: z.string().email().optional(),
  name: z.string().optional(),
});

export interface FakeOAuthDriverOptions {
  baseUrl?: string;
  clientId?: string;
  clientSecret?: string;
}

export class FakeOAuthDriver implements OAuthDriver {
  private baseUrl: string;
  private clientId: string;

  constructor(options?: FakeOAuthDriverOptions) {
    this.baseUrl = (options?.baseUrl ?? 'http://127.0.0.1:4000').replace(/\/v1\/?$/, '');
    this.clientId = options?.clientId ?? 'fake-client-id';
  }

  setBaseUrl(url: string): void {
    // Strip trailing /v1 if present for OAuth endpoints
    this.baseUrl = url.replace(/\/v1\/?$/, '');
  }

  buildAuthorizationUrl(p: { state: string; challenge: string; redirectUri: string }): string {
    const u = new URL(`${this.baseUrl}/oauth/authorize`);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', this.clientId);
    u.searchParams.set('redirect_uri', p.redirectUri);
    u.searchParams.set('scope', 'api.read');
    u.searchParams.set('state', p.state);
    u.searchParams.set('code_challenge', p.challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  }

  async exchangeCode(p: {
    code: string;
    verifier: Secret;
    redirectUri: string;
    signal: AbortSignal;
  }): Promise<OAuthTokens> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: p.code,
      code_verifier: p.verifier.unwrap(),
      redirect_uri: p.redirectUri,
      client_id: this.clientId,
    });

    const res = await this.safePost(`${this.baseUrl}/oauth/token`, body.toString(), p.signal);
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Token exchange failed with status ${res.status}: ${errBody.slice(0, 200)}`,
        res.status === 400 ? 400 : 502,
      );
    }

    const text = await res.text().catch(() => '');
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not json
    }
    const parsed = TokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError(
        'oauth_provider_error',
        `Invalid token response from provider (status ${res.status}): ${text} | issues: ${JSON.stringify(parsed.error.issues)}`,
      );
    }

    const { data } = parsed;
    const expiresAt = data.expires_in ? Date.now() + data.expires_in * 1000 : null;

    return {
      accessToken: new Secret(data.access_token),
      refreshToken: data.refresh_token ? new Secret(data.refresh_token) : null,
      expiresAt,
      scopes: data.scope ? data.scope.split(' ') : ['api.read'],
      tokenType: 'bearer',
    };
  }

  async startDevice(p: { signal: AbortSignal }): Promise<{
    deviceCode: Secret;
    userCode: string;
    verificationUri: string;
    expiresInS: number;
    intervalS: number;
  }> {
    const body = new URLSearchParams({
      client_id: this.clientId,
      scope: 'api.read',
    });

    const res = await this.safePost(`${this.baseUrl}/oauth/device`, body.toString(), p.signal);
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new OAuthError('oauth_provider_error', `Device start failed: ${res.status} ${errBody}`);
    }

    const text = await res.text().catch(() => '');
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not json
    }
    const parsed = DeviceStartResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError(
        'oauth_provider_error',
        `Invalid device start response (status ${res.status}): ${text} | issues: ${JSON.stringify(parsed.error.issues)}`,
      );
    }

    const { data } = parsed;
    return {
      deviceCode: new Secret(data.device_code),
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      expiresInS: data.expires_in,
      intervalS: data.interval,
    };
  }

  async pollDevice(p: { deviceCode: Secret; signal: AbortSignal }): Promise<
    | { status: 'pending'; slowDown?: boolean }
    | { status: 'approved'; tokens: OAuthTokens }
    | { status: 'denied' }
    | { status: 'expired' }
  > {
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: p.deviceCode.unwrap(),
      client_id: this.clientId,
    });

    const res = await this.safePost(`${this.baseUrl}/oauth/device/token`, body.toString(), p.signal);
    if (res.status === 400) {
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const error = json['error'] as string | undefined;

      if (error === 'authorization_pending') {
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

      throw new OAuthError('oauth_provider_error', `Device poll error: ${error ?? 'unknown'}`);
    }

    if (!res.ok) {
      throw new OAuthError('oauth_provider_error', `Device poll HTTP ${res.status}`);
    }

    const json = await res.json().catch(() => null);
    const parsed = TokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid token response from device poll');
    }

    const { data } = parsed;
    const expiresAt = data.expires_in ? Date.now() + data.expires_in * 1000 : null;

    return {
      status: 'approved',
      tokens: {
        accessToken: new Secret(data.access_token),
        refreshToken: data.refresh_token ? new Secret(data.refresh_token) : null,
        expiresAt,
        scopes: data.scope ? data.scope.split(' ') : ['api.read'],
        tokenType: 'bearer',
      },
    };
  }

  async refresh(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<OAuthTokens> {
    if (!p.tokens.refreshToken) {
      throw new OAuthError('oauth_provider_error', 'Cannot refresh: no refresh token available');
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: p.tokens.refreshToken.unwrap(),
      client_id: this.clientId,
    });

    const res = await this.safePost(`${this.baseUrl}/oauth/token`, body.toString(), p.signal);
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const error = json['error'] as string | undefined;
      if (res.status === 400 && (error === 'invalid_grant' || error === 'unauthorized_client')) {
        throw new OAuthError('oauth_provider_error', 'invalid_grant', 400);
      }
      throw new OAuthError('oauth_provider_error', `Refresh failed with HTTP ${res.status}`);
    }

    const json = await res.json().catch(() => null);
    const parsed = TokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid refresh response payload');
    }

    const { data } = parsed;
    const expiresAt = data.expires_in ? Date.now() + data.expires_in * 1000 : null;

    return {
      accessToken: new Secret(data.access_token),
      // Preserve existing refresh token if provider did not rotate
      refreshToken: data.refresh_token ? new Secret(data.refresh_token) : p.tokens.refreshToken,
      expiresAt,
      scopes: data.scope ? data.scope.split(' ') : p.tokens.scopes,
      tokenType: 'bearer',
    };
  }

  async revoke(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<void> {
    const tokenToRevoke = p.tokens.refreshToken?.unwrap() ?? p.tokens.accessToken.unwrap();
    const body = new URLSearchParams({
      token: tokenToRevoke,
      client_id: this.clientId,
    });

    try {
      await this.safePost(`${this.baseUrl}/oauth/revoke`, body.toString(), p.signal);
    } catch {
      // Best-effort revocation
    }
  }

  async identify(p: {
    tokens: OAuthTokens;
    signal: AbortSignal;
  }): Promise<{ subject: string; masked: string; metadata?: Record<string, unknown> }> {
    const res = await fetch(`${this.baseUrl}/oauth/userinfo`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${p.tokens.accessToken.unwrap()}`,
        Accept: 'application/json',
      },
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      throw new OAuthError('oauth_provider_error', `Userinfo failed with HTTP ${res.status}`);
    }

    const json = await res.json().catch(() => null);
    const parsed = UserInfoResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid userinfo response');
    }

    const { data } = parsed;
    const masked = data.email ? maskEmail(data.email) : `sub:${data.sub.slice(0, 6)}...`;

    return {
      subject: data.sub,
      masked,
      metadata: {
        email: data.email,
        name: data.name,
      },
    };
  }

  private async safePost(url: string, body: string, signal: AbortSignal): Promise<Response> {
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
      signal,
      redirect: 'error',
    });
  }
}

export function maskEmail(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return '••••';
  const name = parts[0] ?? '';
  const domain = parts[1] ?? '';
  if (name.length <= 2) {
    return `${name[0] ?? '*'}***@${domain}`;
  }
  return `${name[0]}***${name.slice(-1)}@${domain}`;
}
