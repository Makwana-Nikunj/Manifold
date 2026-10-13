import { z } from 'zod';
import { Secret } from '@manifold/shared';
import { OAuthError } from '../errors.js';
import type { OAuthDriver, OAuthTokens } from '../types.js';
import { maskEmail } from './fake-oauth.js';

const WorkOSTokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  accessToken: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  expires_in: z.number().int().min(1).optional(),
  expiresIn: z.number().int().min(1).optional(),
  token_type: z.string().default('Bearer'),
  user: z
    .object({
      id: z.string().optional(),
      email: z.string().optional(),
      first_name: z.string().optional(),
      last_name: z.string().optional(),
    })
    .optional(),
});

export interface ClineDriverOptions {
  authorizeUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
}

/**
 * Driver for Cline & ClinePass (cline / clinepass) WorkOS OAuth flow
 * per Template D of Oauth-Complete-Guide.md
 */
export class ClineDriver implements OAuthDriver {
  private authorizeUrl: string;
  private tokenUrl: string;
  private clientId: string;
  private clientSecret?: string;

  constructor(options?: ClineDriverOptions) {
    this.authorizeUrl =
      options?.authorizeUrl ??
      process.env['CLINE_OAUTH_AUTHORIZE_URL'] ??
      'https://api.workos.com/sso/authorize';
    this.tokenUrl =
      options?.tokenUrl ??
      process.env['CLINE_OAUTH_TOKEN_URL'] ??
      'https://api.workos.com/sso/token';
    this.clientId =
      options?.clientId ??
      process.env['CLINE_OAUTH_CLIENT_ID'] ??
      'client_cline_workos_id';
    this.clientSecret =
      options?.clientSecret ?? process.env['CLINE_OAUTH_CLIENT_SECRET'];
  }

  buildAuthorizationUrl(p: { state: string; challenge: string; redirectUri: string }): string {
    const url = new URL(this.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', p.redirectUri);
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
        `Cline token exchange failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = WorkOSTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid Cline token exchange response');
    }

    const { data } = parsed;
    const accessStr = data.access_token ?? data.accessToken;
    if (!accessStr) {
      throw new OAuthError('oauth_provider_error', 'Cline token response missing access_token');
    }

    const refreshStr = data.refresh_token ?? data.refreshToken ?? null;
    const expiresInS = data.expires_in ?? data.expiresIn;
    const expiresAt = expiresInS ? Date.now() + expiresInS * 1000 : null;

    return {
      accessToken: new Secret(accessStr),
      refreshToken: refreshStr ? new Secret(refreshStr) : null,
      expiresAt,
      scopes: ['sso'],
      tokenType: 'bearer',
      providerData: {
        userId: data.user?.id ?? null,
        email: data.user?.email ?? null,
      },
    };
  }

  async refresh(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<OAuthTokens> {
    if (!p.tokens.refreshToken) {
      throw new OAuthError('oauth_provider_error', 'Cannot refresh Cline token: no refresh_token present');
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
        `Cline token refresh failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = WorkOSTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid Cline token refresh response');
    }

    const { data } = parsed;
    const newAccessStr = data.access_token ?? data.accessToken;
    if (!newAccessStr) {
      throw new OAuthError('oauth_provider_error', 'Cline refresh response missing access_token');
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
    const rawEmail = p.tokens.providerData?.['email'] as string | undefined;
    const rawUserId = p.tokens.providerData?.['userId'] as string | undefined;

    if (rawEmail || rawUserId) {
      const subject = rawUserId ?? rawEmail!;
      return {
        subject,
        masked: rawEmail ? maskEmail(rawEmail) : `${subject.slice(0, 6)}...`,
        metadata: p.tokens.providerData,
      };
    }

    return {
      subject: 'cline_default_user',
      masked: 'user@cline.bot',
      metadata: p.tokens.providerData,
    };
  }
}
