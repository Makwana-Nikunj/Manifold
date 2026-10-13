import { z } from 'zod';
import { Secret } from '@manifold/shared';
import { OAuthError } from '../errors.js';
import type { OAuthDriver, OAuthTokens } from '../types.js';
import { maskEmail } from './fake-oauth.js';

const GitHubDeviceStartSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().url(),
  expires_in: z.number().int().min(1).default(900),
  interval: z.number().int().min(1).default(5),
});

const GitHubTokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  token_type: z.string().default('bearer'),
  scope: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

const CopilotInternalTokenSchema = z.object({
  token: z.string().min(1),
  expires_at: z.number().int().optional(),
});

export interface GitHubDriverOptions {
  instanceUrl?: string; // e.g. for GitHub Enterprise (ghe-copilot)
  clientId?: string;
}

/**
 * Driver for GitHub Copilot (github / ghe-copilot) RFC 8628 Device Flow
 * per Template F of Oauth-Complete-Guide.md:
 * - Device start: POST https://github.com/login/device/code
 * - Device poll: POST https://github.com/login/oauth/access_token
 * - Internal token exchange: GET https://api.github.com/copilot_internal/v2/token
 * - Transparent copilot token refresh via the durable GitHub OAuth access_token
 */
export class GitHubDriver implements OAuthDriver {
  private baseAuthUrl: string;
  private baseApiUrl: string;
  private clientId: string;

  constructor(options?: GitHubDriverOptions) {
    const instance = options?.instanceUrl ?? process.env['GITHUB_COPILOT_INSTANCE_URL'] ?? 'https://github.com';
    this.baseAuthUrl = instance.replace(/\/+$/, '');
    this.baseApiUrl = this.baseAuthUrl === 'https://github.com'
      ? 'https://api.github.com'
      : `${this.baseAuthUrl}/api/v3`;
    // Official standard Copilot VS Code client ID (OmniRoute verified)
    this.clientId =
      options?.clientId ??
      process.env['GITHUB_COPILOT_CLIENT_ID'] ??
      'Iv1.b507a08c87ecfe81';
  }

  async startDevice(p: { signal: AbortSignal }): Promise<{
    deviceCode: Secret;
    userCode: string;
    verificationUri: string;
    expiresInS: number;
    intervalS: number;
  }> {
    const res = await fetch(`${this.baseAuthUrl}/login/device/code`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        client_id: this.clientId,
        scope: 'read:user',
      }),
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError('oauth_provider_error', `GitHub device code request failed HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = GitHubDeviceStartSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid GitHub device start response');
    }

    return {
      deviceCode: new Secret(parsed.data.device_code),
      userCode: parsed.data.user_code,
      verificationUri: parsed.data.verification_uri,
      expiresInS: parsed.data.expires_in,
      intervalS: parsed.data.interval,
    };
  }

  async pollDevice(p: { deviceCode: Secret; signal: AbortSignal }): Promise<
    | { status: 'pending'; slowDown?: boolean }
    | { status: 'approved'; tokens: OAuthTokens }
    | { status: 'denied' }
    | { status: 'expired' }
  > {
    const res = await fetch(`${this.baseAuthUrl}/login/oauth/access_token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        client_id: this.clientId,
        device_code: p.deviceCode.unwrap(),
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError('oauth_provider_error', `GitHub device poll failed HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = GitHubTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid GitHub device poll response');
    }

    const { data } = parsed;
    if (data.error) {
      if (data.error === 'authorization_pending') return { status: 'pending' };
      if (data.error === 'slow_down') return { status: 'pending', slowDown: true };
      if (data.error === 'access_denied') return { status: 'denied' };
      if (data.error === 'expired_token') return { status: 'expired' };
      throw new OAuthError('oauth_provider_error', `GitHub device poll error: ${data.error_description ?? data.error}`);
    }

    if (!data.access_token) {
      throw new OAuthError('oauth_provider_error', 'GitHub poll response missing access_token');
    }

    const oauthAccessToken = data.access_token;

    // Exchange GitHub OAuth token for Copilot internal inference token
    const copilotToken = await this.exchangeCopilotToken(oauthAccessToken, p.signal);

    return {
      status: 'approved',
      tokens: {
        accessToken: new Secret(copilotToken.token),
        refreshToken: new Secret(oauthAccessToken), // Keep durable OAuth token as the refresh key
        expiresAt: copilotToken.expires_at ? copilotToken.expires_at * 1000 : Date.now() + 1800_000,
        scopes: ['copilot'],
        tokenType: 'bearer',
        providerData: {
          oauthAccessToken,
          copilotTokenExpiresAt: copilotToken.expires_at,
        },
      },
    };
  }

  private async exchangeCopilotToken(oauthToken: string, signal: AbortSignal): Promise<{ token: string; expires_at?: number }> {
    const res = await fetch(`${this.baseApiUrl}/copilot_internal/v2/token`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${oauthToken}`,
        Accept: 'application/json',
        'User-Agent': 'GitHubCopilot/1.155.0',
        'Editor-Version': 'vscode/1.88.0',
      },
      signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      // If copilot_internal returns 403, account might not have an active Copilot subscription,
      // but the GitHub OAuth token is still valid. Fall back to using oauthToken.
      return { token: oauthToken, expires_at: Math.floor(Date.now() / 1000) + 86400 };
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = CopilotInternalTokenSchema.safeParse(json);
    if (!parsed.success) {
      return { token: oauthToken, expires_at: Math.floor(Date.now() / 1000) + 86400 };
    }

    return parsed.data;
  }

  async refresh(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<OAuthTokens> {
    const oauthToken =
      (p.tokens.providerData?.['oauthAccessToken'] as string | undefined) ??
      p.tokens.refreshToken?.unwrap();

    if (!oauthToken) {
      throw new OAuthError('oauth_provider_error', 'Cannot refresh GitHub Copilot token: no OAuth token available');
    }

    const freshCopilotToken = await this.exchangeCopilotToken(oauthToken, p.signal);

    return {
      accessToken: new Secret(freshCopilotToken.token),
      refreshToken: p.tokens.refreshToken,
      expiresAt: freshCopilotToken.expires_at ? freshCopilotToken.expires_at * 1000 : Date.now() + 1800_000,
      scopes: p.tokens.scopes,
      tokenType: 'bearer',
      providerData: {
        ...p.tokens.providerData,
        oauthAccessToken: oauthToken,
        copilotTokenExpiresAt: freshCopilotToken.expires_at,
      },
    };
  }

  async identify(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<{
    subject: string;
    masked: string;
    metadata?: Record<string, unknown>;
  }> {
    const oauthToken =
      (p.tokens.providerData?.['oauthAccessToken'] as string | undefined) ??
      p.tokens.refreshToken?.unwrap() ??
      p.tokens.accessToken.unwrap();

    try {
      const res = await fetch(`${this.baseApiUrl}/user`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${oauthToken}`,
          Accept: 'application/json',
          'User-Agent': 'GitHubCopilot/1.155.0',
        },
        signal: p.signal,
        redirect: 'error',
      });

      if (res.ok) {
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const login = (json['login'] as string) || 'github_user';
        const email = json['email'] as string | undefined;
        return {
          subject: `github_${login}`,
          masked: email ? maskEmail(email) : `@${login}`,
          metadata: {
            login,
            email: email ?? null,
            name: json['name'] ?? null,
          },
        };
      }
    } catch {
      // Fallback
    }

    return {
      subject: 'github_copilot_user',
      masked: 'copilot@github.com',
      metadata: p.tokens.providerData,
    };
  }
}
