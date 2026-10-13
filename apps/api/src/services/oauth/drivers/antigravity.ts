import { z } from 'zod';
import { Secret } from '@manifold/shared';
import { OAuthError } from '../errors.js';
import type { OAuthDriver, OAuthTokens } from '../types.js';
import { maskEmail } from './fake-oauth.js';
import {
  ensureAntigravityProjectAssigned,
  onboardUser,
} from './antigravity-onboarding.js';

const GoogleTokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  accessToken: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  expires_in: z.number().int().min(1).optional(),
  expiresIn: z.number().int().min(1).optional(),
  token_type: z.string().default('Bearer'),
  id_token: z.string().optional(),
});

export interface AntigravityDriverOptions {
  authorizeUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
}

/**
 * Driver for Google Antigravity CLI (antigravity / agy) PKCE OAuth flow
 * Reconstructed from OmniRoute release/v3.8.52 (Google OAuth + Cloud Code Assist onboarding)
 */
export class AntigravityDriver implements OAuthDriver {
  private authorizeUrl: string;
  private tokenUrl: string;
  private clientId: string;
  private clientSecret?: string;

  constructor(options?: AntigravityDriverOptions) {
    this.authorizeUrl =
      options?.authorizeUrl ??
      process.env['ANTIGRAVITY_OAUTH_AUTHORIZE_URL'] ??
      'https://accounts.google.com/o/oauth2/v2/auth';
    this.tokenUrl =
      options?.tokenUrl ??
      process.env['ANTIGRAVITY_OAUTH_TOKEN_URL'] ??
      'https://oauth2.googleapis.com/token';
    this.clientId =
      options?.clientId ??
      process.env['ANTIGRAVITY_OAUTH_CLIENT_ID'] ??
      process.env['GOOGLE_OAUTH_CLIENT_ID'] ??
      process.env['GOOGLE_ANTIGRAVITY_CLIENT_ID'] ??
      process.env['GOOGLE_CLIENT_ID'] ??
      '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
    this.clientSecret =
      options?.clientSecret ??
      process.env['ANTIGRAVITY_OAUTH_CLIENT_SECRET'] ??
      process.env['GOOGLE_OAUTH_CLIENT_SECRET'] ??
      process.env['GOOGLE_CLIENT_SECRET'] ??
      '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';
  }

  buildAuthorizationUrl(p: { state: string; challenge: string; redirectUri: string }): string {
    const url = new URL(this.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', p.redirectUri);
    url.searchParams.set(
      'scope',
      'openid email profile https://www.googleapis.com/auth/cloud-platform',
    );
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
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
    // Avoid sending empty client_secret
    if (this.clientSecret && this.clientSecret.trim().length > 0) {
      body['client_secret'] = this.clientSecret.trim();
    }

    const res = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(body).toString(),
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Antigravity token exchange failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = GoogleTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid Antigravity token exchange response');
    }

    const { data } = parsed;
    const accessStr = data.access_token ?? data.accessToken;
    if (!accessStr) {
      throw new OAuthError('oauth_provider_error', 'Antigravity token response missing access_token');
    }

    const refreshStr = data.refresh_token ?? data.refreshToken ?? null;
    const expiresInS = data.expires_in ?? data.expiresIn;
    const expiresAt = expiresInS ? Date.now() + expiresInS * 1000 : null;

    // OmniRoute 5-step automatic flow:
    // refresh -> loadCodeAssist -> onboardUser -> retry loadCodeAssist -> save to DB
    // Fixed: bounded 8s inline attempt when empty, fire-and-forget when existing
    let projectId: string | null = null;
    let requiresManualProject = false;

    try {
      const bootstrap = await ensureAntigravityProjectAssigned(
        accessStr,
        AbortSignal.timeout(8000),
      );
      if (bootstrap.projectId) {
        projectId = bootstrap.projectId;
      } else if (bootstrap.requiresManualProject) {
        requiresManualProject = true;
      }
    } catch {
      // Graceful degradation: non-fatal, can retry or use manual project
    }

    if (!projectId && process.env['GOOGLE_CLOUD_PROJECT']) {
      projectId = process.env['GOOGLE_CLOUD_PROJECT'];
    }

    const providerData: Record<string, unknown> = {};
    if (projectId) {
      providerData['projectId'] = projectId;
    }
    if (requiresManualProject) {
      providerData['requiresManualProject'] = true;
    }

    return {
      accessToken: new Secret(accessStr),
      refreshToken: refreshStr ? new Secret(refreshStr) : null,
      expiresAt,
      scopes: [
        'openid',
        'email',
        'profile',
        'https://www.googleapis.com/auth/cloud-platform',
      ],
      tokenType: 'bearer',
      providerData,
    };
  }

  async refresh(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<OAuthTokens> {
    if (!p.tokens.refreshToken) {
      throw new OAuthError('oauth_provider_error', 'Cannot refresh Antigravity token: no refresh_token present');
    }

    const body: Record<string, string> = {
      grant_type: 'refresh_token',
      refresh_token: p.tokens.refreshToken.unwrap(),
      client_id: this.clientId,
    };
    if (this.clientSecret && this.clientSecret.trim().length > 0) {
      body['client_secret'] = this.clientSecret.trim();
    }

    const res = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(body).toString(),
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Antigravity token refresh failed HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const parsed = GoogleTokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError('oauth_provider_error', 'Invalid Antigravity token refresh response');
    }

    const { data } = parsed;
    const newAccessStr = data.access_token ?? data.accessToken;
    if (!newAccessStr) {
      throw new OAuthError('oauth_provider_error', 'Antigravity refresh response missing access_token');
    }

    const newRefreshStr = data.refresh_token ?? data.refreshToken;
    const expiresInS = data.expires_in ?? data.expiresIn;
    const expiresAt = expiresInS ? Date.now() + expiresInS * 1000 : null;

    // Fire-and-forget onboarding check if account already had a project
    const existingProjectId = (p.tokens.providerData?.['projectId'] as string) || null;
    if (existingProjectId) {
      void onboardUser(newAccessStr, 'legacy-tier').catch(() => {});
    }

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
    const projectId = (p.tokens.providerData?.['projectId'] as string) || null;
    const requiresManualProject = Boolean(p.tokens.providerData?.['requiresManualProject']);

    try {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${p.tokens.accessToken.unwrap()}` },
        signal: p.signal,
      });
      if (res.ok) {
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const email = json['email'] as string | undefined;
        const sub = (json['sub'] as string) || email || 'antigravity_user';
        return {
          subject: sub,
          masked: email ? maskEmail(email) : `${sub.slice(0, 6)}...`,
          metadata: {
            email: email ?? null,
            name: json['name'] ?? null,
            projectId,
            requires_manual_project: requiresManualProject,
          },
        };
      }
    } catch {
      // Fallback
    }

    return {
      subject: 'antigravity_default_user',
      masked: 'agy@google.com',
      metadata: {
        ...p.tokens.providerData,
        projectId,
        requires_manual_project: requiresManualProject,
      },
    };
  }
}
