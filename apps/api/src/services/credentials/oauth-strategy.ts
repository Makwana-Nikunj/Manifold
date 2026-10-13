import { Secret } from '@manifold/shared';
import type { EncryptedOAuthCredentials, OAuthTokens } from '../oauth/types.js';

export function serializeOAuthCredentials(tokens: OAuthTokens): string {
  const payload: EncryptedOAuthCredentials = {
    v: 1,
    accessToken: tokens.accessToken.unwrap(),
    refreshToken: tokens.refreshToken ? tokens.refreshToken.unwrap() : null,
    expiresAt: tokens.expiresAt,
    scopes: tokens.scopes,
    tokenType: tokens.tokenType,
  };
  if (tokens.providerData) {
    payload.providerData = tokens.providerData;
  }
  return JSON.stringify(payload);
}

export function parseOAuthCredentials(rawJson: string): {
  accessToken: Secret;
  refreshToken: Secret | null;
  expiresAt: number | null;
  scopes: string[];
  tokenType: 'bearer';
  providerData?: Record<string, unknown>;
} {
  const parsed = JSON.parse(rawJson) as EncryptedOAuthCredentials;
  if (!parsed.accessToken) {
    throw new Error('Malformed OAuth credential blob: missing accessToken');
  }

  return {
    accessToken: new Secret(parsed.accessToken),
    refreshToken: parsed.refreshToken ? new Secret(parsed.refreshToken) : null,
    expiresAt: parsed.expiresAt ?? null,
    scopes: parsed.scopes ?? [],
    tokenType: 'bearer',
    providerData: parsed.providerData,
  };
}

export function maskOAuthIdentity(
  subject: string,
  metadata?: Record<string, unknown>,
): string {
  const email = (metadata?.['email'] as string) ?? '';
  if (email && email.includes('@')) {
    const parts = email.split('@');
    const user = parts[0] ?? '';
    const domain = parts[1] ?? '';
    if (user.length <= 2) {
      return `${user.slice(0, 1)}***@${domain}`;
    }
    return `${user.slice(0, 1)}***${user.slice(-1)}@${domain}`;
  }

  if (subject.length > 8) {
    return `${subject.slice(0, 3)}••••${subject.slice(-4)}`;
  }
  return `sub:••••${subject.slice(-2)}`;
}

/**
 * Unwraps an account's decrypted secret string, extracting the accessToken
 * if the credentials blob is an OAuth JSON payload, or returning the raw string.
 */
export function extractAccountApiKey(rawSecretString: string): string {
  try {
    const parsed = JSON.parse(rawSecretString);
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.accessToken === 'string' && parsed.accessToken) return parsed.accessToken;
      if (typeof parsed.access_token === 'string' && parsed.access_token) return parsed.access_token;
      if (typeof parsed.token === 'string' && parsed.token) return parsed.token;
      if (typeof parsed.apiKey === 'string' && parsed.apiKey) return parsed.apiKey;
    }
  } catch {
    // Not JSON, standard raw API key
  }
  return rawSecretString;
}

