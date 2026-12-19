/**
 * Shared constants for the Personal AI Gateway.
 */

/** Maximum request body size in bytes (1 MB default, 10 MB for inference vision payloads) */
export const MAX_REQUEST_BODY_SIZE = 1_048_576;
export const MAX_INFERENCE_BODY_SIZE = 10_485_760;

/** Maximum output tokens cap */
export const MAX_OUTPUT_TOKENS = 16_384;

/** Maximum messages per request */
export const MAX_MESSAGES = 200;

/** Maximum tools per request */
export const MAX_TOOLS = 128;

/** Maximum stop sequences */
export const MAX_STOP_SEQUENCES = 4;

/** Default global deadline in milliseconds */
export const DEFAULT_DEADLINE_MS = 60_000;

/** Default max attempts per request */
export const DEFAULT_MAX_ATTEMPTS = 3;

/** Minimum attempt budget in milliseconds */
export const MIN_ATTEMPT_BUDGET_MS = 2_000;

/** Default connect + response-headers timeout in milliseconds */
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/** Default first-meaningful-event timeout in milliseconds */
export const DEFAULT_TTFT_TIMEOUT_MS = 15_000;

/** Default non-streaming attempt timeout in milliseconds */
export const DEFAULT_ATTEMPT_TIMEOUT_MS = 45_000;

/** Mid-stream idle timeout in milliseconds */
export const MID_STREAM_IDLE_TIMEOUT_MS = 30_000;

/** Max stream duration in milliseconds (10 min) */
export const MAX_STREAM_DURATION_MS = 600_000;

/** Graceful shutdown drain in milliseconds */
export const SHUTDOWN_DRAIN_MS = 25_000;

/** Pre-commit buffer limits */
export const PREAMBLE_MAX_EVENTS = 8;
export const PREAMBLE_MAX_BYTES = 16_384;

/** Database pool settings */
export const DB_POOL_MAX = 5;
export const DB_ACQUIRE_TIMEOUT_MS = 5_000;

/** Snapshot refresh interval in milliseconds (1 hour default to allow serverless DB auto-suspend) */
export const SNAPSHOT_REFRESH_INTERVAL_MS = 3_600_000;

/** Usage buffer settings (bucket-only by default: flush every 40 events, no timer) */
export const USAGE_BUFFER_MAX = 5_000;
export const USAGE_FLUSH_INTERVAL_MS = 0;
export const USAGE_FLUSH_BATCH_SIZE = 40;

/** Retention cleanup batch size */
export const RETENTION_CLEANUP_BATCH_SIZE = 5_000;

/** Cooldown settings */
export const RATE_LIMIT_COOLDOWN_MS = 30_000;
export const RATE_LIMIT_COOLDOWN_MAX_MS = 600_000;
export const FAILURE_COOLDOWN_MS = 5_000;
export const FAILURE_COOLDOWN_MAX_MS = 300_000;
export const CONSECUTIVE_FAILURES_THRESHOLD = 3;

/** In-request jitter caps */
export const MAX_JITTER_MS = 250;
export const MAX_TOTAL_SLEEP_MS = 500;

/** SSE heartbeat interval in milliseconds */
export const SSE_HEARTBEAT_INTERVAL_MS = 15_000;

/** Max outbound response size for non-streaming (10 MB) */
export const MAX_UPSTREAM_RESPONSE_SIZE = 10_485_760;

/** Session cookie max age (7 days in seconds) */
export const SESSION_MAX_AGE_S = 7 * 24 * 60 * 60;

/** Default key rotation grace period (24 hours in milliseconds) */
export const DEFAULT_KEY_GRACE_PERIOD_MS = 24 * 60 * 60 * 1000;

/** Maximum fan-out in multi-call strategies (parallel/synthesis) (§6.4) */
export const MAX_STRATEGY_FAN_OUT = 4;

/** Maximum sequential pipeline stages (§6.4) */
export const MAX_PIPELINE_STAGES = 5;

/** Maximum total upstream calls per combo run (§6.4) */
export const MAX_COMBO_UPSTREAM_CALLS = 8;

/** Default usage steps buffer cap (events + steps) (§6.10) */
export const USAGE_STEPS_BUFFER_MAX = 20_000;
