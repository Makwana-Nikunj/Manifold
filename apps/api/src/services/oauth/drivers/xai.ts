import { z } from 'zod';
import { Secret } from '@manifold/shared';
import { OAuthError } from '../errors.js';
import type { OAuthDriver, OAuthTokens } from '../types.js';
import { maskEmail } from './fake-oauth.js';

const XAITokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  accessToken: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  expires_in: z.number().int().min(1).optional(),
  expiresIn: z.number().int().min(1).optional(),
  token_type: z.string().default('Bearer'),
  email: z.string().optional(),
  sub: z.string().optional(),
});

export interface XAIDriverOptions {
  authorizeUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
}

/**
 * Driver for xAI OAuth (xai-oauth) PKCE flow
 * per Template C of Oauth-Complete-Guide.md
 */
export class XAIOAuthDriver implements OAuthDriver {
  private authorizeUrl: string;
  private tokenUrl: string;
  private clientId: string;
  private clientSecret?: string;

  constructor(options?: XAIDriverOptions) {
    this.authorizeUrl =
      options?.authorizeUrl ??
      process.env['XAI_OAUTH_AUTHORIZE_URL'] ??
      'https://api.x.ai/oauth/authorize';
    this.tokenUrl =
      options?.tokenUrl ??
      process.env['XAI_OAUTH_TOKEN_URL'] ??
      'https://api.x.ai/oauth/token';
    this.clientId =
      options?.clientId ??
      process.env['XAI_OAUTH_CLIENT_ID'] ??
      'xai-oauth-client';
    this.clientSecret =
      options?.clientSecret ?? process.env['XAI_OAUTH_CLIENT_SECRET'];
  }

  buildAuthorizationUrl(p: { state: string; challenge: string; redirectUri: string }): string {
    const url = new URL(this.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', p.redirectUri);
    url.searchParams.set('scope', 'openid email profile model.chat');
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
        `xAI token exchange failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = XAITokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid xAI token exchange response');
    }

    const { data } = parsed;
    const accessStr = data.access_token ?? data.accessToken;
    if (!accessStr) {
      throw new OAuthError('oauth_provider_error', 'xAI token response missing access_token');
    }

    const refreshStr = data.refresh_token ?? data.refreshToken ?? null;
    const expiresInS = data.expires_in ?? data.expiresIn;
    const expiresAt = expiresInS ? Date.now() + expiresInS * 1000 : null;

    return {
      accessToken: new Secret(accessStr),
      refreshToken: refreshStr ? new Secret(refreshStr) : null,
      expiresAt,
      scopes: ['openid', 'model.chat'],
      tokenType: 'bearer',
      providerData: {
        email: data.email ?? null,
        sub: data.sub ?? null,
      },
    };
  }

  async refresh(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<OAuthTokens> {
    if (!p.tokens.refreshToken) {
      throw new OAuthError('oauth_provider_error', 'Cannot refresh xAI token: no refresh_token present');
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
        `xAI token refresh failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = XAITokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid xAI token refresh response');
    }

    const { data } = parsed;
    const newAccessStr = data.access_token ?? data.accessToken;
    if (!newAccessStr) {
      throw new OAuthError('oauth_provider_error', 'xAI refresh response missing access_token');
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
    const rawSub = p.tokens.providerData?.['sub'] as string | undefined;
    const rawEmail = p.tokens.providerData?.['email'] as string | undefined;

    if (rawSub || rawEmail) {
      const subject = rawSub ?? rawEmail!;
      return {
        subject,
        masked: rawEmail ? maskEmail(rawEmail) : `${subject.slice(0, 6)}...`,
        metadata: p.tokens.providerData,
      };
    }

    return {
      subject: 'xai_default_user',
      masked: 'user@x.ai',
      metadata: p.tokens.providerData,
    };
  }
}
