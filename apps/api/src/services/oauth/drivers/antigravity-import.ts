/**
 * Antigravity CLI (`agy`) token file import — parse, validate, and enrich.
 *
 * Ported from OmniRoute release/v3.8.52:
 *   src/lib/oauth/utils/agyAuthImport.ts
 *
 * Supports two import shapes:
 *   1. agy CLI token file (paste/upload) — nested under `.token` or flat top-level
 *   2. Remote-mode credential blob — `omniroute-cred-v1....` base64 string
 *
 * The agy CLI stores tokens at ~/.antigravity/credentials.json with shape:
 *   { "token": { "access_token": "...", "refresh_token": "...", "expiry": "2026-...", "token_type": "Bearer" }, "auth_method": "google_oauth" }
 */

import { Secret } from '@manifold/shared';
import type { OAuthTokens } from '../types.js';
import { loadCodeAssist } from './antigravity-onboarding.js';

// ---------------------------------------------------------------------------
// Error class — clean HTTP responses, never raw stack traces
// ---------------------------------------------------------------------------

export class AgyAuthFileError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = 'invalid_request') {
    super(message);
    this.name = 'AgyAuthFileError';
    this.status = status;
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ParsedAgyAuth {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresAt: string | null;
  authMethod: string | null;
}

export interface EnrichedAgyAuth extends ParsedAgyAuth {
  email: string | null;
  projectId: string | null;
  tier: string | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type JsonRecord = Record<string, unknown>;

function toRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

// ---------------------------------------------------------------------------
// Parse & validate agy token file
// ---------------------------------------------------------------------------

/**
 * Parse the Antigravity CLI (`agy`) token file. It nests the token under `.token`,
 * uses an ISO `expiry` string, and has NO `id_token`. A flat top-level shape is
 * accepted as a fallback.
 */
export function parseAndValidateAgyToken(raw: unknown): ParsedAgyAuth {
  const doc = toRecord(raw);

  // agy nests credentials under `.token`; fall back to the top level for flat exports.
  const rawToken = doc['token'];
  const token =
    rawToken && typeof rawToken === 'object' ? toRecord(rawToken) : doc;

  const accessToken = toNonEmptyString(token['access_token']);
  const refreshToken = toNonEmptyString(token['refresh_token']);

  if (!accessToken) {
    throw new AgyAuthFileError(
      'access_token is missing or empty in the agy token file',
      400,
      'missing_access_token',
    );
  }

  if (!refreshToken) {
    throw new AgyAuthFileError(
      'refresh_token is missing or empty in the agy token file',
      400,
      'missing_refresh_token',
    );
  }

  // agy uses an ISO `expiry`; also accept a unix-ms `expiry_date`/`expires_at` for safety.
  let expiresAt: string | null = null;
  const rawExpiry = token['expiry'] ?? token['expiry_date'] ?? token['expires_at'];
  if (typeof rawExpiry === 'string' && rawExpiry.length > 0) {
    // ISO 8601 string
    const parsed = new Date(rawExpiry);
    if (!isNaN(parsed.getTime())) {
      expiresAt = parsed.toISOString();
    }
  } else if (typeof rawExpiry === 'number' && rawExpiry > 0) {
    // Unix milliseconds or seconds
    const ts = rawExpiry > 1e12 ? rawExpiry : rawExpiry * 1000;
    expiresAt = new Date(ts).toISOString();
  }

  const tokenType = toNonEmptyString(token['token_type']) ?? 'Bearer';
  const authMethod = toNonEmptyString(doc['auth_method']) ?? null;

  return {
    accessToken,
    refreshToken,
    tokenType,
    expiresAt,
    authMethod,
  };
}

// ---------------------------------------------------------------------------
// Parse omniroute-cred-v1 remote mode blob
// ---------------------------------------------------------------------------

/**
 * Decode a remote-mode credential blob (`omniroute-cred-v1....`).
 * Format: `omniroute-cred-v1.<base64url(JSON)>`
 * JSON payload: { access_token, refresh_token, token_type, expiry }
 */
export function parseRemoteModeBlob(blob: string): ParsedAgyAuth {
  if (!blob.startsWith('omniroute-cred-v1.')) {
    throw new AgyAuthFileError(
      'Invalid remote mode credential blob: must start with omniroute-cred-v1.',
      400,
      'invalid_blob_prefix',
    );
  }

  const b64Part = blob.slice('omniroute-cred-v1.'.length);
  let decoded: string;
  try {
    decoded = Buffer.from(b64Part, 'base64url').toString('utf8');
  } catch {
    try {
      decoded = Buffer.from(b64Part, 'base64').toString('utf8');
    } catch {
      throw new AgyAuthFileError(
        'Failed to decode remote mode credential blob (invalid base64)',
        400,
        'invalid_blob_encoding',
      );
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    throw new AgyAuthFileError(
      'Remote mode credential blob contains invalid JSON',
      400,
      'invalid_blob_json',
    );
  }

  return parseAndValidateAgyToken(parsed);
}

// ---------------------------------------------------------------------------
// Enrich with Google userinfo + Cloud Code project
// ---------------------------------------------------------------------------

/**
 * Fetch Google userinfo email and Cloud Code projectId for a parsed agy token.
 */
export async function enrichAgyAuth(
  parsed: ParsedAgyAuth,
  signal?: AbortSignal,
): Promise<EnrichedAgyAuth> {
  let email: string | null = null;
  let projectId: string | null = null;
  let tier: string | null = null;

  // 1. Google userinfo
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${parsed.accessToken}` },
      signal: signal ?? AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const json = (await res.json().catch(() => ({}))) as JsonRecord;
      email = toNonEmptyString(json['email']);
    }
  } catch {
    // Non-fatal
  }

  // 2. Cloud Code projectId via loadCodeAssist
  try {
    const codeAssist = await loadCodeAssist(
      parsed.accessToken,
      signal ?? AbortSignal.timeout(8000),
    );
    if (codeAssist.cloudaicompanionProject) {
      projectId = codeAssist.cloudaicompanionProject;
    }
    tier =
      codeAssist.currentTier?.id ?? codeAssist.tierId ?? 'legacy-tier';
  } catch {
    // Non-fatal
  }

  return {
    ...parsed,
    email,
    projectId,
    tier,
  };
}

// ---------------------------------------------------------------------------
// Convert enriched agy auth to OAuthTokens for coordinator persistence
// ---------------------------------------------------------------------------

/**
 * Convert an enriched agy import into the standard OAuthTokens shape
 * used by the coordinator's `completeTokensPersist`.
 */
export function agyAuthToOAuthTokens(enriched: EnrichedAgyAuth): OAuthTokens {
  const providerData: Record<string, unknown> = {};
  if (enriched.projectId) {
    providerData['projectId'] = enriched.projectId;
  }
  if (enriched.tier) {
    providerData['tier'] = enriched.tier;
  }
  if (enriched.authMethod) {
    providerData['authMethod'] = enriched.authMethod;
  }
  providerData['importedAt'] = new Date().toISOString();

  let expiresAt: number | null = null;
  if (enriched.expiresAt) {
    const ts = new Date(enriched.expiresAt).getTime();
    if (!isNaN(ts)) {
      expiresAt = ts;
    }
  }

  return {
    accessToken: new Secret(enriched.accessToken),
    refreshToken: new Secret(enriched.refreshToken),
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

// ---------------------------------------------------------------------------
// Auto-detect local agy login
// ---------------------------------------------------------------------------

/**
 * Attempt to detect and parse a local agy CLI login from the default
 * credential file paths.
 */
export function getLocalAgyCredentialPaths(): string[] {
  const home =
    process.env['HOME'] ??
    process.env['USERPROFILE'] ??
    '';
  if (!home) return [];

  return [
    `${home}/.antigravity/credentials.json`,
    `${home}/.config/antigravity/credentials.json`,
    `${home}/AppData/Roaming/antigravity/credentials.json`,
  ];
}
