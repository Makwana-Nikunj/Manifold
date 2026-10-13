import type { Secret } from '@manifold/shared';

export interface OAuthTokens {
  accessToken: Secret;
  refreshToken: Secret | null;      // null = none issued or supported
  expiresAt: number | null;         // epoch ms; null = unknown
  scopes: string[];
  tokenType: 'bearer';
  providerData?: Record<string, unknown>;
}

export interface OAuthDriver {
  // PKCE
  buildAuthorizationUrl?(p: { state: string; challenge: string; redirectUri: string }): string;
  exchangeCode?(p: { code: string; verifier: Secret; redirectUri: string; signal: AbortSignal }): Promise<OAuthTokens>;
  
  // Device
  startDevice?(p: { signal: AbortSignal }): Promise<{
    deviceCode: Secret;
    userCode: string;
    verificationUri: string;
    expiresInS: number;
    intervalS: number;
  }>;
  pollDevice?(p: { deviceCode: Secret; signal: AbortSignal }): Promise<
    | { status: 'pending'; slowDown?: boolean }
    | { status: 'approved'; tokens: OAuthTokens }
    | { status: 'denied' }
    | { status: 'expired' }
  >;
  
  // Lifecycle
  refresh?(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<OAuthTokens>;
  revoke?(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<void>;
  identify(p: { tokens: OAuthTokens; signal: AbortSignal }): Promise<{
    subject: string;
    masked: string;
    metadata?: Record<string, unknown>;
  }>;
}

export interface EncryptedOAuthCredentials {
  v: 1;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  scopes: string[];
  tokenType: 'bearer';
  providerData?: Record<string, unknown>;
}
