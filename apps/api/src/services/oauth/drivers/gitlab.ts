import { z } from 'zod';
import { Secret } from '@manifold/shared';
import { OAuthError } from '../errors.js';
import type { OAuthDriver, OAuthTokens } from '../types.js';
import { maskEmail } from './fake-oauth.js';

const GitLabTokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  accessToken: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  expires_in: z.number().int().min(1).optional(),
  expiresIn: z.number().int().min(1).optional(),
  token_type: z.string().default('Bearer'),
});

export interface GitLabDriverOptions {
  instanceUrl?: string; // e.g. https://gitlab.com or self-hosted GitLab
  clientId?: string;
  clientSecret?: string;
}

/**
 * Driver for GitLab Duo (gitlab-duo) OAuth flow
 * per Template C of Oauth-Complete-Guide.md
 */
export class GitLabDriver implements OAuthDriver {
  private baseAuthUrl: string;
  private clientId: string;
  private clientSecret?: string;

  constructor(options?: GitLabDriverOptions) {
    const instance = options?.instanceUrl ?? process.env['GITLAB_DUO_INSTANCE_URL'] ?? 'https://gitlab.com';
    this.baseAuthUrl = instance.replace(/\/+$/, '');
    this.clientId =
      options?.clientId ??
      process.env['GITLAB_DUO_OAUTH_CLIENT_ID'] ??
      'gitlab-duo-client-id';
    this.clientSecret =
      options?.clientSecret ?? process.env['GITLAB_DUO_OAUTH_CLIENT_SECRET'];
  }

  buildAuthorizationUrl(p: { state: string; challenge: string; redirectUri: string }): string {
    const url = new URL(`${this.baseAuthUrl}/oauth/authorize`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', p.redirectUri);
    url.searchParams.set('scope', 'ai_features read_user openid');
    url.searchParams.set('state', p.state);
    url.searchParams.set('code_challenge', p.challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  async exchangeCode(p: {
    code: string;
    verifier: Secret;
    redirectUri: string;
    signal: AbortSignal;
  }): Promise<OAuthTokens> {
    const body: Record<string, string> = {
      grant_type: 'authorization_code',
      code: p.code,
      code_verifier: p.verifier.unwrap(),
      redirect_uri: p.redirectUri,
      client_id: this.clientId,
    };
    if (this.clientSecret) {
      body['client_secret'] = this.clientSecret;
    }

    const res = await fetch(`${this.baseAuthUrl}/oauth/token`, {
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
        `GitLab token exchange failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = GitLabTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid GitLab token exchange response');
    }

    const { data } = parsed;
    const accessStr = data.access_token ?? data.accessToken;
    if (!accessStr) {
      throw new OAuthError('oauth_provider_error', 'GitLab token response missing access_token');
    }

    const refreshStr = data.refresh_token ?? data.refreshToken ?? null;
    const expiresInS = data.expires_in ?? data.expiresIn;
    const expiresAt = expiresInS ? Date.now() + expiresInS * 1000 : null;

    return {
      accessToken: new Secret(accessStr),
      refreshToken: refreshStr ? new Secret(refreshStr) : null,
      expiresAt,
      scopes: ['ai_features', 'read_user'],
      tokenType: 'bearer',
      providerData: {},
    };
  }

  async refresh(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<OAuthTokens> {
    if (!p.tokens.refreshToken) {
      throw new OAuthError('oauth_provider_error', 'Cannot refresh GitLab token: no refresh_token present');
    }

    const body: Record<string, string> = {
      grant_type: 'refresh_token',
      refresh_token: p.tokens.refreshToken.unwrap(),
      client_id: this.clientId,
    };
    if (this.clientSecret) {
      body['client_secret'] = this.clientSecret;
    }

    const res = await fetch(`${this.baseAuthUrl}/oauth/token`, {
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
        `GitLab token refresh failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = GitLabTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid GitLab token refresh response');
    }

    const { data } = parsed;
    const newAccessStr = data.access_token ?? data.accessToken;
    if (!newAccessStr) {
      throw new OAuthError('oauth_provider_error', 'GitLab refresh response missing access_token');
    }

    const newRefreshStr = data.refresh_token ?? data.refreshToken;
    const expiresInS = data.expires_in ?? data.expiresIn;
    const expiresAt = expiresInS ? Date.now() + expiresInS * 1000 : null;

    return {
      accessToken: new Secret(newAccessStr),
      refreshToken: newRefreshStr ? new Secret(newRefreshStr) : p.tokens.refreshToken,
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
    try {
      const res = await fetch(`${this.baseAuthUrl}/api/v4/user`, {
        headers: { Authorization: `Bearer ${p.tokens.accessToken.unwrap()}` },
        signal: p.signal,
      });
      if (res.ok) {
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const username = json['username'] as string | undefined;
        const email = json['email'] as string | undefined;
        const sub = username ?? email ?? 'gitlab_user';
        return {
          subject: `gitlab_${sub}`,
          masked: email ? maskEmail(email) : `@${sub}`,
          metadata: { username, email: email ?? null },
        };
      }
    } catch {
      // Fallback
    }

    return {
      subject: 'gitlab_default_user',
      masked: 'duo@gitlab.com',
      metadata: p.tokens.providerData,
    };
  }
}
