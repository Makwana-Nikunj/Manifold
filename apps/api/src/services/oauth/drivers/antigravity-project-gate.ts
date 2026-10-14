/**
 * #11284 — Antigravity OAuth connect-time DEGRADE marking for accounts without
 * a Cloud Code projectId. Shared helper used by the OAuth route's `exchange`,
 * `poll-callback`, and the shared persistOAuthConnection path.
 *
 * Ported from OmniRoute release/v3.8.52:
 *   src/lib/oauth/antigravityProjectGate.ts
 *
 * Maintainer direction on #11284: do NOT reject the connect — SAVE the
 * connection but mark it degraded, so the refresh token stays stored and the
 * request-time bootstrap can self-heal it (persistDiscoveredAntigravityProjectId
 * flips the row back to active). Confirmed-BYOP accounts get disabled by
 * markAntigravityMissingCloudCodeProject() on the first dispatch instead.
 */

export type AntigravityDegradedProjectState = {
  /** Persist with this status instead of "active". */
  testStatus: 'degraded';
  errorCode: string;
  lastErrorType: string;
  lastError: string;
  /** Non-fatal warning surfaced in the connect response for the dashboard. */
  warning: string;
};

/** Providers whose Cloud Code projectId is expected at connect time. */
const PROJECT_EXPECTED_PROVIDERS = new Set(['antigravity', 'agy']);

const BYOP_WARNING =
  'Connected, but Google did not assign a Cloud Code project to this account (BYOP). ' +
  'Create a GCP Project at console.cloud.google.com and complete Gemini Code Assist onboarding; ' +
  'the account is marked degraded until then and cannot serve requests.';

const DISCOVERY_FAILED_WARNING =
  'Connected, but the Google Cloud Code projectId could not be discovered during login ' +
  '(loadCodeAssist/onboardUser failed). The account is marked degraded; discovery retries ' +
  'automatically on the first request.';

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Determine whether an Antigravity connection is missing its projectId and
 * should be saved as `degraded` rather than `active`. Returns `null` when
 * the account is healthy (projectId present or provider is not Antigravity).
 */
export function antigravityDegradedProjectState(
  provider: string,
  providerData: Record<string, unknown> | undefined,
): AntigravityDegradedProjectState | null {
  if (!PROJECT_EXPECTED_PROVIDERS.has(provider)) return null;

  const data = toRecord(providerData);
  const projectId = data['projectId'];

  // If we have a projectId, the account is healthy
  if (typeof projectId === 'string' && projectId.length > 0) {
    return null;
  }

  const requiresManualProject = Boolean(data['requiresManualProject']);

  if (requiresManualProject) {
    return {
      testStatus: 'degraded',
      errorCode: 'antigravity_byop',
      lastErrorType: 'missing_project',
      lastError: 'Account requires manual GCP project setup (BYOP)',
      warning: BYOP_WARNING,
    };
  }

  return {
    testStatus: 'degraded',
    errorCode: 'antigravity_project_discovery_failed',
    lastErrorType: 'project_discovery_failed',
    lastError: 'Cloud Code projectId not discovered at connect time',
    warning: DISCOVERY_FAILED_WARNING,
  };
}

/**
 * Build updated status fields to persist. Returns a partial update object
 * suitable for drizzle `.set()`. When `degradedState` is null the account
 * is marked healthy.
 */
export function antigravityPersistStatus(
  degradedState: AntigravityDegradedProjectState | null,
): {
  status: string;
  lastTestStatus: string | null;
  lastErrorCategory: string | null;
} {
  if (degradedState) {
    return {
      status: 'degraded',
      lastTestStatus: degradedState.testStatus,
      lastErrorCategory: degradedState.errorCode,
    };
  }
  return {
    status: 'healthy',
    lastTestStatus: null,
    lastErrorCategory: null,
  };
}

/**
 * When a discovered projectId arrives at request time, clear any degraded
 * status that was left over from connect time.
 */
export function antigravityClearDegraded(): {
  status: string;
  lastTestStatus: string | null;
  lastErrorCategory: string | null;
} {
  return {
    status: 'healthy',
    lastTestStatus: null,
    lastErrorCategory: null,
  };
}
