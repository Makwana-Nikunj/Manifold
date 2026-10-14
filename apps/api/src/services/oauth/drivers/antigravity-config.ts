/**
 * Antigravity upstream URL configuration and model alias resolution.
 *
 * Ported from OmniRoute release/v3.8.52:
 *   open-sse/config/antigravityUpstream.ts
 *   open-sse/config/antigravityModelAliases.ts
 *
 * daily-cloudcode-pa.googleapis.com is listed first because it serves inference
 * traffic. cloudcode-pa.googleapis.com is the fallback and also handles quota
 * reads. Both must use the same host logic to avoid the bug where quota reads
 * go to cloudcode-pa while inference runs on daily-cloudcode-pa.
 */

// ---------------------------------------------------------------------------
// Upstream base URLs
// ---------------------------------------------------------------------------

/** Primary runtime hosts — daily first (inference), stable second (fallback). */
export const ANTIGRAVITY_RUNTIME_BASE_URLS = Object.freeze([
  'https://daily-cloudcode-pa.googleapis.com',
  'https://cloudcode-pa.googleapis.com',
]);

/** Discovery hosts — superset of runtime for model listing. */
export const ANTIGRAVITY_DISCOVERY_BASE_URLS = Object.freeze([
  ...ANTIGRAVITY_RUNTIME_BASE_URLS,
  'https://daily-cloudcode-pa.sandbox.googleapis.com',
]);

/** Bootstrap hosts — used by loadCodeAssist / onboardUser. */
export const ANTIGRAVITY_BOOTSTRAP_BASE_URLS = Object.freeze([
  'https://cloudcode-pa.googleapis.com/v1internal',
  'https://daily-cloudcode-pa.googleapis.com/v1internal',
]);

// ---------------------------------------------------------------------------
// Model aliases
// ---------------------------------------------------------------------------

/**
 * Model alias map: display IDs → upstream endpoint model IDs.
 * Mirrors OmniRoute's ANTIGRAVITY_MODEL_ALIASES from antigravityModelAliases.ts.
 */
export const ANTIGRAVITY_MODEL_ALIASES: Readonly<Record<string, string>> =
  Object.freeze({
    // Gemini 3.7 Flash tiers → shared tiered endpoint
    'gemini-3.7-flash': 'gemini-3.7-flash-tiered',
    'gemini-3.7-flash-high': 'gemini-3.7-flash-tiered',
    'gemini-3.7-flash-medium': 'gemini-3.7-flash-tiered',
    'gemini-3.7-flash-low': 'gemini-3.7-flash-tiered',

    // Gemini 3.8 Flash — served directly at tier ids, bare → default high
    'gemini-3.8-flash': 'gemini-3.8-flash-high',
    'gemini-3.8-flash-tiered': 'gemini-3.8-flash-high',

    // GPT-OSS
    'gpt-oss-120b': 'gpt-oss-120b-medium',

    // Gemini 3.1 Pro
    'gemini-3.1-pro-high': 'gemini-pro-agent',

    // Gemini 3 Pro image
    'gemini-3-pro-image-preview': 'gemini-3-pro-image',

    // Legacy Claude display ids → current upstream ids
    'gemini-claude-sonnet-4-5': 'claude-sonnet-4-6',
    'gemini-claude-sonnet-4-5-thinking': 'claude-sonnet-4-6',
    'gemini-claude-opus-4-5-thinking': 'claude-opus-4-6-thinking',
  });

/**
 * Per-request upstream-id fallback chains for callable model tiers.
 * Each chain starts with its own key; every candidate appears at most once.
 */
export const ANTIGRAVITY_PRO_FALLBACK_CHAINS: Readonly<
  Record<string, readonly string[]>
> = Object.freeze({
  'gemini-3.1-pro-low': Object.freeze([
    'gemini-3.1-pro-low',
    'gemini-3-pro-low',
  ]),
});

/**
 * Resolve a model ID through the alias map. Returns the upstream model ID
 * if an alias exists, otherwise returns the input unchanged.
 */
export function resolveAntigravityModelAlias(modelId: string): string {
  return ANTIGRAVITY_MODEL_ALIASES[modelId] ?? modelId;
}

/**
 * Return the ordered upstream-id fallback chain for a model.
 * If no fallback chain is defined, returns a single-element array.
 */
export function getAntigravityModelFallbacks(
  modelId: string,
): readonly string[] {
  const resolved = resolveAntigravityModelAlias(modelId);
  return ANTIGRAVITY_PRO_FALLBACK_CHAINS[resolved] ?? [resolved];
}

// ---------------------------------------------------------------------------
// Request URL builders
// ---------------------------------------------------------------------------

/**
 * Build the streaming or non-streaming inference URL for a given base.
 */
export function buildAntigravityInferenceUrl(
  baseUrl: string,
  stream: boolean,
): string {
  const base = baseUrl.replace(/\/$/, '');
  return stream
    ? `${base}/v1internal:streamGenerateContent?alt=sse`
    : `${base}/v1internal:generateContent`;
}

/**
 * Get the primary inference URL (first runtime base).
 */
export function getAntigravityInferenceUrl(stream: boolean = false): string {
  const primary =
    ANTIGRAVITY_RUNTIME_BASE_URLS[0] ??
    'https://daily-cloudcode-pa.googleapis.com';
  return buildAntigravityInferenceUrl(primary, stream);
}

// ---------------------------------------------------------------------------
// Fingerprint headers
// ---------------------------------------------------------------------------

/** Standard Antigravity user-agent header value. */
export const ANTIGRAVITY_USER_AGENT = 'antigravity/2.5.5 windows/amd64';

/** Standard Antigravity X-Goog-Api-Client header value. */
export const ANTIGRAVITY_API_CLIENT_HEADER =
  'google-api-nodejs-client/8.0.0';

/**
 * Build standard Antigravity request headers for inference calls.
 */
export function buildAntigravityHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'User-Agent': ANTIGRAVITY_USER_AGENT,
    'X-Goog-Api-Client': ANTIGRAVITY_API_CLIENT_HEADER,
    'Content-Type': 'application/json',
  };
}
