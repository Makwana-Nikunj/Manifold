import { z } from 'zod';
import { Secret } from '@manifold/shared';
import { OAuthError } from '../errors.js';
import type { OAuthDriver, OAuthTokens } from '../types.js';
import { maskEmail } from './fake-oauth.js';

const ClaudeTokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  accessToken: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  expires_in: z.number().int().min(1).optional(),
  expiresIn: z.number().int().min(1).optional(),
  token_type: z.string().default('Bearer'),
  id_token: z.string().optional(),
  account_tier: z.string().optional(),
  plan: z.string().optional(),
  subscription_type: z.string().optional(),
  email: z.string().optional(),
  sub: z.string().optional(),
});

export interface ClaudeDriverOptions {
  authorizeUrl?: string;
  tokenUrl?: string;
  bootstrapUrl?: string;
  clientId?: string;
  clientSecret?: string;
}

/**
 * Driver for Claude Code (claude / cc) Authorization Code + PKCE flow
 * per Template C of Oauth-Complete-Guide.md:
 * - Browser redirect to claude.ai/oauth/authorize with fixed redirect_uri
 * - PKCE code exchange with User-Agent & anthropic-beta headers
 * - Metadata enrichment (plan, tier, organization)
 * - Automatic refresh token rotation
 */
export class ClaudeDriver implements OAuthDriver {
  private authorizeUrl: string;
  private tokenUrl: string;
  private bootstrapUrl: string;
  private clientId: string;
  private clientSecret?: string;

  constructor(options?: ClaudeDriverOptions) {
    this.authorizeUrl =
      options?.authorizeUrl ??
      process.env['CLAUDE_OAUTH_AUTHORIZE_URL'] ??
      'https://claude.ai/oauth/authorize';
    this.tokenUrl =
      options?.tokenUrl ??
      process.env['CLAUDE_OAUTH_TOKEN_URL'] ??
      'https://console.anthropic.com/v1/oauth/token';
    this.bootstrapUrl =
      options?.bootstrapUrl ??
      process.env['CLAUDE_OAUTH_BOOTSTRAP_URL'] ??
      'https://api.anthropic.com/api/claude_cli/bootstrap';
    this.clientId =
      options?.clientId ??
      process.env['CLAUDE_OAUTH_CLIENT_ID'] ??
      'claude-code-client-id';
    this.clientSecret =
      options?.clientSecret ?? process.env['CLAUDE_OAUTH_CLIENT_SECRET'];
  }

  buildAuthorizationUrl(p: { state: string; challenge: string; redirectUri: string }): string {
    const url = new URL(this.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', p.redirectUri);
    url.searchParams.set('scope', 'openid profile email');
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
        'User-Agent': 'claude-code/1.0.0',
        'anthropic-beta': 'claude-code-20250219',
      },
      body: JSON.stringify(body),
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Claude token exchange failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = ClaudeTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid Claude token exchange response');
    }

    const { data } = parsed;
    const accessTokenStr = data.access_token ?? data.accessToken;
    if (!accessTokenStr) {
      throw new OAuthError('oauth_provider_error', 'Claude token response missing access_token');
    }

    const refreshTokenStr = data.refresh_token ?? data.refreshToken ?? null;
    const expiresInS = data.expires_in ?? data.expiresIn;
    const expiresAt = expiresInS ? Date.now() + expiresInS * 1000 : null;

    const plan = data.plan ?? data.account_tier ?? data.subscription_type ?? null;

    return {
      accessToken: new Secret(accessTokenStr),
      refreshToken: refreshTokenStr ? new Secret(refreshTokenStr) : null,
      expiresAt,
      scopes: ['openid', 'profile', 'email'],
      tokenType: 'bearer',
      providerData: {
        plan,
        accountTier: data.account_tier ?? null,
        email: data.email ?? null,
        sub: data.sub ?? null,
      },
    };
  }

  async refresh(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<OAuthTokens> {
    if (!p.tokens.refreshToken) {
      throw new OAuthError('oauth_provider_error', 'Cannot refresh Claude token: no refresh_token present');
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
        'User-Agent': 'claude-code/1.0.0',
        'anthropic-beta': 'claude-code-20250219',
      },
      body: JSON.stringify(body),
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Claude token refresh failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = ClaudeTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid Claude token refresh response');
    }

    const { data } = parsed;
    const newAccessStr = data.access_token ?? data.accessToken;
    if (!newAccessStr) {
      throw new OAuthError('oauth_provider_error', 'Claude refresh response missing access_token');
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
      providerData: {
        ...p.tokens.providerData,
        plan: data.plan ?? p.tokens.providerData?.['plan'] ?? null,
      },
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

    // Try bootstrap identity endpoint
    try {
      const res = await fetch(this.bootstrapUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${p.tokens.accessToken.unwrap()}`,
          Accept: 'application/json',
          'User-Agent': 'claude-code/1.0.0',
          'anthropic-beta': 'claude-code-20250219',
        },
        signal: p.signal,
        redirect: 'error',
      });
      if (res.ok) {
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const email = (json['email'] ?? json['user_email']) as string | undefined;
        const accountId = (json['account_uuid'] ?? json['accountUUID'] ?? json['id']) as string | undefined;
        const sub = accountId ?? email ?? 'claude_account';
        return {
          subject: sub,
          masked: email ? maskEmail(email) : `${sub.slice(0, 6)}...`,
          metadata: {
            ...p.tokens.providerData,
            organizationUUID: json['organization_uuid'] ?? json['organizationUUID'] ?? null,
            organizationType: json['organization_type'] ?? json['organizationType'] ?? null,
          },
        };
      }
    } catch {
      // Fallback
    }

    const fallbackSub = 'claude_default_user';
    return {
      subject: fallbackSub,
      masked: 'claude@anthropic.com',
      metadata: p.tokens.providerData,
    };
  }
}
