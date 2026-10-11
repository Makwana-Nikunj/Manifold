/**
 * Stable error codes for the Personal AI Gateway.
 * Every error response uses one of these codes.
 * See: §13 Appendix A — Stable error codes
 */

export const ErrorCode = {
  // 400 — Client errors
  INVALID_REQUEST: 'invalid_request',
  UNSUPPORTED_CAPABILITY: 'unsupported_capability',
  UNSUPPORTED_PARAMETER: 'unsupported_parameter',
  CONTEXT_LENGTH_EXCEEDED: 'context_length_exceeded',
  AMBIGUOUS_MODEL: 'ambiguous_model',
  COMBO_REQUIRES_RUN_ENDPOINT: 'combo_requires_run_endpoint',
  TOOLS_NOT_SUPPORTED_BY_STRATEGY: 'tools_not_supported_by_strategy',
  REQUEST_EXCEEDS_BUDGET: 'request_exceeds_budget',
  UNKNOWN_PRICE_BLOCKED: 'unknown_price_blocked',
  INVALID_COMBO: 'invalid_combo',
  EMBEDDING_SPACE_MISMATCH: 'embedding_space_mismatch',

  // 401 — Auth errors
  INVALID_API_KEY: 'invalid_api_key',
  KEY_REVOKED: 'key_revoked',
  KEY_EXPIRED: 'key_expired',
  UNAUTHORIZED: 'unauthorized',
  INVALID_ADMIN_CREDENTIALS: 'invalid_admin_credentials',

  // 403
  FORBIDDEN_MODEL: 'forbidden_model',
  FORBIDDEN: 'forbidden',

  // 404
  MODEL_NOT_FOUND: 'model_not_found',
  UNSUPPORTED_ENDPOINT: 'unsupported_endpoint',
  NOT_FOUND: 'not_found',

  // 413
  REQUEST_TOO_LARGE: 'request_too_large',

  // 429
  RATE_LIMITED: 'rate_limited',
  OVERLOADED: 'overloaded',
  ALL_CANDIDATES_RATE_LIMITED: 'all_candidates_rate_limited',
  BUDGET_EXCEEDED: 'budget_exceeded',

  // 502
  ALL_CANDIDATES_FAILED: 'all_candidates_failed',
  INVALID_STAGE_OUTPUT: 'invalid_stage_output',
  PIPELINE_STAGE_FAILED: 'pipeline_stage_failed',
  INSUFFICIENT_SUCCESSES: 'insufficient_successes',

  // 503
  CONFIG_UNAVAILABLE: 'config_unavailable',

  // 504
  DEADLINE_EXCEEDED: 'deadline_exceeded',

  // SSE error event (after commit)
  UPSTREAM_STREAM_ERROR: 'upstream_stream_error',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * Map from error code to default HTTP status
 */
export const ErrorCodeToStatus: Record<ErrorCode, number> = {
  [ErrorCode.INVALID_REQUEST]: 400,
  [ErrorCode.UNSUPPORTED_CAPABILITY]: 400,
  [ErrorCode.UNSUPPORTED_PARAMETER]: 400,
  [ErrorCode.CONTEXT_LENGTH_EXCEEDED]: 400,
  [ErrorCode.AMBIGUOUS_MODEL]: 400,
  [ErrorCode.COMBO_REQUIRES_RUN_ENDPOINT]: 400,
  [ErrorCode.TOOLS_NOT_SUPPORTED_BY_STRATEGY]: 400,
  [ErrorCode.REQUEST_EXCEEDS_BUDGET]: 400,
  [ErrorCode.UNKNOWN_PRICE_BLOCKED]: 400,
  [ErrorCode.INVALID_COMBO]: 400,
  [ErrorCode.EMBEDDING_SPACE_MISMATCH]: 400,

  [ErrorCode.INVALID_API_KEY]: 401,
  [ErrorCode.KEY_REVOKED]: 401,
  [ErrorCode.KEY_EXPIRED]: 401,
  [ErrorCode.UNAUTHORIZED]: 401,
  [ErrorCode.INVALID_ADMIN_CREDENTIALS]: 401,

  [ErrorCode.FORBIDDEN_MODEL]: 403,
  [ErrorCode.FORBIDDEN]: 403,

  [ErrorCode.MODEL_NOT_FOUND]: 404,
  [ErrorCode.UNSUPPORTED_ENDPOINT]: 404,
  [ErrorCode.NOT_FOUND]: 404,

  [ErrorCode.REQUEST_TOO_LARGE]: 413,

  [ErrorCode.RATE_LIMITED]: 429,
  [ErrorCode.OVERLOADED]: 429,
  [ErrorCode.ALL_CANDIDATES_RATE_LIMITED]: 429,
  [ErrorCode.BUDGET_EXCEEDED]: 429,

  [ErrorCode.ALL_CANDIDATES_FAILED]: 502,
  [ErrorCode.INVALID_STAGE_OUTPUT]: 502,
  [ErrorCode.PIPELINE_STAGE_FAILED]: 502,
  [ErrorCode.INSUFFICIENT_SUCCESSES]: 502,

  [ErrorCode.CONFIG_UNAVAILABLE]: 503,

  [ErrorCode.DEADLINE_EXCEEDED]: 504,

  [ErrorCode.UPSTREAM_STREAM_ERROR]: 500,
};
