import { z } from 'zod';

// ---------------------------------------------------------------------------
// Gateway error response shape (OpenAI-compatible)
// ---------------------------------------------------------------------------

export const GatewayErrorResponseSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    code: z.string(),
    param: z.string().nullable().optional(),
  }),
  request_id: z.string(),
});

export type GatewayErrorResponse = z.infer<typeof GatewayErrorResponseSchema>;

// ---------------------------------------------------------------------------
// Health endpoint responses
// ---------------------------------------------------------------------------

export const HealthLiveResponseSchema = z.object({
  status: z.enum(['ok']),
});

export const HealthReadyResponseSchema = z.object({
  status: z.enum(['ok', 'not_ready']),
  reason: z.string().optional(),
  snapshot_age_ms: z.number().nullable().optional(),
  config_stale: z.boolean().optional(),
});

export type HealthLiveResponse = z.infer<typeof HealthLiveResponseSchema>;
export type HealthReadyResponse = z.infer<typeof HealthReadyResponseSchema>;

// ---------------------------------------------------------------------------
// Environment config schema (validated at startup)
// ---------------------------------------------------------------------------

export const AppEnvSchema = z.enum(['dev', 'prod']);
export type AppEnv = z.infer<typeof AppEnvSchema>;

export const EnvironmentConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_ENV: AppEnvSchema,
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  PUBLIC_ORIGIN: z.string().url(),
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_DIRECT: z.string().min(1).optional(),
  ENC_KEYS: z.string().min(1),
  ENC_CURRENT_VERSION: z.string().min(1),
  SESSION_SECRET: z.string().min(32),
  ADMIN_PASSWORD_HASH: z.string().min(1),
  MAX_UPSTREAM_CONCURRENCY: z.coerce.number().int().min(1).max(256).default(32),
  USAGE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
});

export type EnvironmentConfig = z.infer<typeof EnvironmentConfigSchema>;

// ---------------------------------------------------------------------------
// Provider account status
// ---------------------------------------------------------------------------

export const AccountStatus = {
  UNKNOWN: 'unknown',
  HEALTHY: 'healthy',
  RATE_LIMITED: 'rate_limited',
  AUTH_FAILED: 'auth_failed',
  UNAVAILABLE: 'unavailable',
  DISABLED: 'disabled',
} as const;

export type AccountStatus = (typeof AccountStatus)[keyof typeof AccountStatus];

// ---------------------------------------------------------------------------
// Model capabilities (tri-state: true | false | null)
// ---------------------------------------------------------------------------

export const ModelCapabilitiesSchema = z.object({
  chat: z.boolean().nullable().default(null),
  stream: z.boolean().nullable().default(null),
  tools: z.boolean().nullable().default(null),
  vision: z.boolean().nullable().default(null),
});

export type ModelCapabilities = z.infer<typeof ModelCapabilitiesSchema>;

// ---------------------------------------------------------------------------
// Gateway key format: gw_<env>_<id>_<secret>
// ---------------------------------------------------------------------------

export const GATEWAY_KEY_PREFIX = 'gw_';

export const GatewayKeyFormatSchema = z
  .string()
  .regex(
    /^gw_(dev|prod)_[a-z2-7]+_[A-Za-z0-9_-]+$/,
    'Gateway key must be in format: gw_<env>_<id>_<secret>',
  );
