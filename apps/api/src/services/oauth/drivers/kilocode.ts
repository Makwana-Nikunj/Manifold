import { z } from 'zod';
import { Secret } from '@manifold/shared';
import { OAuthError } from '../errors.js';
import type { OAuthDriver, OAuthTokens } from '../types.js';
import { maskEmail } from './fake-oauth.js';

const KiloCodeDeviceStartSchema = z.object({
  code: z.string().min(1).optional(),
  device_code: z.string().min(1).optional(),
  user_code: z.string().optional(),
  verification_url: z.string().optional(),
  verification_uri: z.string().optional(),
  verificationUrl: z.string().optional(),
  verificationUri: z.string().optional(),
  expiresIn: z.number().int().min(1).optional(),
  expires_in: z.number().int().min(1).optional(),
  interval: z.number().int().min(1).default(5),
});

export interface KiloCodeDriverOptions {
  baseUrl?: string;
  deviceUrl?: string;
}

/**
 * Driver for Kilo Code (kilocode) custom device flow per Section 6 of oauth-provider-implementation-plan.md:
 * - Initiate: POST /api/device-auth/codes with {}
 * - Response: code, verification_url, expiresIn, interval
 * - Poll: GET /api/device-auth/codes/{code}
 * - Statuses: 202 pending, 403 denied, 410 expired, 200 approved with token
 * - Observed payload has no refresh token (normalized to refreshToken = null, lifecycle: manual_reauthorization)
 */
export class KiloCodeDriver implements OAuthDriver {
  private baseUrl: string;
  private deviceUrl: string;

  constructor(options?: KiloCodeDriverOptions) {
    this.baseUrl = (options?.baseUrl ?? 'https://api.kilo.ai').replace(/\/+$/, '');
    this.deviceUrl = options?.deviceUrl ?? `${this.baseUrl}/api/device-auth/codes`;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.replace(/\/+$/, '');
    this.deviceUrl = `${this.baseUrl}/api/device-auth/codes`;
  }

  async startDevice(p: { signal: AbortSignal }): Promise<{
    deviceCode: Secret;
    userCode: string;
    verificationUri: string;
    expiresInS: number;
    intervalS: number;
  }> {
    const res = await fetch(this.deviceUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({}),
      signal: p.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Kilo Code device start failed with HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = await res.json().catch(() => null);
    const parsed = KiloCodeDeviceStartSchema.safeParse(json);
    if (!parsed.success) {
      throw new OAuthError(
        'oauth_provider_error',
        `Invalid Kilo Code device start response: ${JSON.stringify(parsed.error.issues)}`,
      );
    }

    const { data } = parsed;
    const deviceCodeStr = data.code ?? data.device_code;
    if (!deviceCodeStr) {
      throw new OAuthError('oauth_provider_error', 'Kilo Code device start response missing code');
    }

    const userCode = data.user_code ?? deviceCodeStr;
    const verificationUri =
      data.verificationUrl ??
      data.verification_url ??
      data.verificationUri ??
      data.verification_uri ??
      `https://app.kilo.ai/device-auth?code=${encodeURIComponent(userCode)}`;
    const expiresInS = data.expiresIn ?? data.expires_in ?? 600;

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
    const code = p.deviceCode.unwrap();
    const pollUrl = `${this.deviceUrl}/${encodeURIComponent(code)}`;

    const res = await fetch(pollUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal: p.signal,
      redirect: 'error',
    });

    if (res.status === 202) {
      return { status: 'pending' };
    }

    if (res.status === 403) {
      return { status: 'denied' };
    }

    if (res.status === 410) {
      return { status: 'expired' };
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new OAuthError(
        'oauth_provider_error',
        `Kilo Code device poll failed with HTTP ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const token = (json['token'] ?? json['access_token']) as string | undefined;

    if (!token) {
      // In case status is returned in JSON payload:
      const status = json['status'] as string | undefined;
      if (status === 'pending') return { status: 'pending' };
      if (status === 'denied') return { status: 'denied' };
      if (status === 'expired') return { status: 'expired' };

      throw new OAuthError('oauth_provider_error', 'Kilo Code approved device response missing token');
    }

    const expiresIn = (json['expiresIn'] ?? json['expires_in']) as number | undefined;
    const expiresAt = expiresIn ? Date.now() + expiresIn * 1000 : null;

    // Per audit spec: "observed payload had no refresh token"
    return {
      status: 'approved',
      tokens: {
        accessToken: new Secret(token),
        refreshToken: null,
        expiresAt,
        scopes: ['api.read'],
        tokenType: 'bearer',
        providerData: json['user'] ? { user: json['user'] } : undefined,
      },
    };
  }

  async identify(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<{
    subject: string;
    masked: string;
    metadata?: Record<string, unknown>;
  }> {
    const user = p.tokens.providerData?.['user'] as Record<string, unknown> | undefined;
    if (user && (user['id'] || user['email'])) {
      const subject = String(user['id'] ?? user['email']);
      const email = typeof user['email'] === 'string' ? user['email'] : undefined;
      return {
        subject,
        masked: email ? maskEmail(email) : `kilo:${subject.slice(0, 8)}`,
        metadata: user,
      };
    }

    try {
      const res = await fetch(`${this.baseUrl}/api/user`, {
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
        const sub = String(data['id'] ?? data['sub'] ?? 'kilocode_user');
        const email = typeof data['email'] === 'string' ? data['email'] : undefined;
        return {
          subject: sub,
          masked: email ? maskEmail(email) : `kilo:${sub.slice(0, 8)}`,
          metadata: data,
        };
      }
    } catch {
      // Offline fallback
    }

    return {
      subject: 'kilocode_default_user',
      masked: 'kilo***@kilo.ai',
    };
  }
}
