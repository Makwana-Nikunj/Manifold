import { z } from 'zod';
import {
  SNAPSHOT_REFRESH_INTERVAL_MS,
  USAGE_FLUSH_BATCH_SIZE,
  USAGE_FLUSH_INTERVAL_MS,
} from './constants.js';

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
  ENABLE_NEW_STRATEGIES: z.coerce.boolean().default(false),
  ENABLE_OAUTH_PROVIDERS: z.coerce.boolean().default(false),
  ENABLE_RATE_LIMITING: z.coerce.boolean().default(false),
  OAUTH_FLOW_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  OAUTH_MAX_PENDING_FLOWS: z.coerce.number().int().min(1).max(50).default(3),
  OAUTH_REFRESH_LEAD_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  OAUTH_REFRESH_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
  SNAPSHOT_REFRESH_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(86_400_000)
    .default(SNAPSHOT_REFRESH_INTERVAL_MS),
  USAGE_FLUSH_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(86_400_000)
    .default(USAGE_FLUSH_INTERVAL_MS),
  USAGE_FLUSH_BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(1)
    .max(1_000)
    .default(USAGE_FLUSH_BATCH_SIZE),
});

export type EnvironmentConfig = z.infer<typeof EnvironmentConfigSchema>;

export const AccountStatus = {
  UNKNOWN: 'unknown',
  HEALTHY: 'healthy',
  RATE_LIMITED: 'rate_limited',
  AUTH_FAILED: 'auth_failed',
  UNAVAILABLE: 'unavailable',
  DISABLED: 'disabled',
  NEEDS_REAUTH: 'needs_reauth',
  QUOTA_EXHAUSTED: 'quota_exhausted',
} as const;

export type AccountStatus = (typeof AccountStatus)[keyof typeof AccountStatus];

// ---------------------------------------------------------------------------
// Provider Presets & Categories (§3, §4, Phase 9A)
// ---------------------------------------------------------------------------

export const ProviderCategorySchema = z.enum([
  'api_key',
  'oauth',
  'cloud',
  'compatible',
  'local',
]);
export type ProviderCategory = z.infer<typeof ProviderCategorySchema>;

export const AuthTypeSchema = z.enum([
  'api_key',
  'oauth2_pkce',
  'oauth2_device',
  'cloud_credentials',
  'none',
]);
export type AuthType = z.infer<typeof AuthTypeSchema>;

export const CredentialFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  type: z.enum(['text', 'password']),
  required: z.boolean().default(true),
  placeholder: z.string().optional(),
  description: z.string().optional(),
});
export type CredentialField = z.infer<typeof CredentialFieldSchema>;

export const NoticeSchema = z.object({
  type: z.enum(['data_policy', 'terms', 'quirk', 'info']),
  title: z.string().min(1),
  message: z.string().min(1),
});
export type Notice = z.infer<typeof NoticeSchema>;

export const OAuthPresetConfigSchema = z.object({
  authorizeUrl: z.string().optional(),
  tokenUrl: z.string().optional(),
  revokeUrl: z.string().optional(),
  deviceUrl: z.string().optional(),
  deviceTokenUrl: z.string().optional(),
  scopes: z.array(z.string()).default([]),
  clientAuth: z.enum(['none', 'basic', 'post']).default('none').optional(),
  redirectPath: z.string().default('/dashboard/oauth/callback'),
  refreshLeadSeconds: z.number().int().positive().default(300).optional(),
  allowedHosts: z.array(z.string()).default([]).optional(),
  refreshStrategy: z.string().optional(),
});
export type OAuthPresetConfig = z.infer<typeof OAuthPresetConfigSchema>;

export const PresetDefaultModelSchema = z.object({
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  contextLimit: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  capabilities: z.object({
    chat: z.boolean().nullable().optional(),
    stream: z.boolean().nullable().optional(),
    tools: z.boolean().nullable().optional(),
    vision: z.boolean().nullable().optional(),
  }).optional(),
  pricing: z
    .object({
      inputPerMtok: z.number().min(0).optional(),
      outputPerMtok: z.number().min(0).optional(),
      currency: z.string().default('USD').optional(),
    })
    .optional(),
});
export type PresetDefaultModel = z.infer<typeof PresetDefaultModelSchema>;

export const ConnectionMethodSchema = z.enum([
  'authorization_code_pkce',
  'device_code_rfc8628',
  'custom_device_code',
  'admin_configured_oauth',
  'api_key',
  'token_import',
  'local_cli_import',
  'keychain_import',
]);
export type ConnectionMethod = z.infer<typeof ConnectionMethodSchema>;

export const CredentialLifecycleSchema = z.enum([
  'refresh_token',
  're_mint_inference_token',
  're_register_client',
  'manual_reauthorization',
  'external_cli_managed',
  'unknown_until_verified',
]);
export type CredentialLifecycle = z.infer<typeof CredentialLifecycleSchema>;

export const InferenceProtocolSchema = z.enum([
  'openai_chat_completions',
  'openai_responses',
  'anthropic_messages',
  'provider_native',
  'streaming_only',
  'unknown_until_verified',
]);
export type InferenceProtocol = z.infer<typeof InferenceProtocolSchema>;

export const ReadinessSchema = z.enum([
  'researched',
  'auth_implemented',
  'inference_verified',
  'ready',
  'terms_blocked',
  'deprecated',
]);
export type Readiness = z.infer<typeof ReadinessSchema>;

export const PresetManifestSchema = z.object({
  id: z.string().min(1),
  connectionMethods: z.array(ConnectionMethodSchema),
  lifecycle: CredentialLifecycleSchema,
  inference: InferenceProtocolSchema,
  capabilities: z.object({
    streaming: z.enum(['native', 'buffered', 'unsupported', 'unverified']),
    tools: z.enum(['native', 'unsupported', 'unverified']),
    modelDiscovery: z.enum(['live', 'static', 'manual', 'unsupported', 'unverified']),
  }),
  readiness: ReadinessSchema,
  evidence: z.object({
    dossier: z.string(),
    sourceRevision: z.string().optional(),
    verifiedAt: z.string().optional(),
  }),
});
export type PresetManifest = z.infer<typeof PresetManifestSchema>;

export const ProviderPresetSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  name: z.string().optional(),
  icon: z.string().optional(),
  category: ProviderCategorySchema,
  authType: AuthTypeSchema,
  readiness: ReadinessSchema.default('ready').optional(),
  manifest: PresetManifestSchema.optional(),
  credentialFields: z.array(CredentialFieldSchema).default([]),
  oauth: OAuthPresetConfigSchema.optional(),
  baseUrl: z.string().min(1),
  authHeader: z.enum(['bearer', 'x-api-key', 'none']).optional(),
  endpoints: z.array(z.enum(['chat', 'embeddings'])).default(['chat']),
  tags: z.array(z.enum(['free_tier'])).default([]),
  notices: z.array(NoticeSchema).default([]),
  docsUrl: z.string().optional(),
  rateLimitScope: z.enum(['account', 'account_model', 'model']).default('account'),
  supports: z
    .object({
      chat: z.boolean().optional(),
      stream: z.boolean().optional(),
      tools: z.boolean().optional(),
      vision: z.boolean().optional(),
      jsonMode: z.boolean().optional(),
      params: z.record(z.boolean()).optional(),
    })
    .default({}),
  discovery: z
    .object({
      modelsEndpoint: z.boolean().default(true),
    })
    .default({ modelsEndpoint: true }),
  modelsDiscovery: z.boolean().optional(),
  dataPolicyNote: z.string().optional(),
  description: z.string().optional(),
  quirks: z.record(z.unknown()).optional(),
  suggestedModels: z.array(z.string()).optional(),
  defaultModels: z.array(PresetDefaultModelSchema).default([]),
});
export type ProviderPreset = z.infer<typeof ProviderPresetSchema>;

export const CategoryMetadata: Record<
  ProviderCategory,
  { label: string; description: string; order: number }
> = {
  api_key: {
    label: 'API Key Providers',
    description: 'Official provider APIs authenticated with your secret key.',
    order: 1,
  },
  oauth: {
    label: 'OAuth Providers',
    description: 'Providers with official OAuth 2.0 authorization. Sign in once; tokens refresh automatically.',
    order: 2,
  },
  cloud: {
    label: 'Cloud Platforms',
    description: 'Cloud AI platforms using multi-field IAM credentials and endpoints.',
    order: 3,
  },
  compatible: {
    label: 'Compatible Endpoints',
    description: 'Custom OpenAI-compatible or Anthropic-compatible endpoints.',
    order: 4,
  },
  local: {
    label: 'Local & Self-Hosted',
    description: 'Local and self-hosted models running on your machine or private cluster.',
    order: 5,
  },
};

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

export const KeyScopeSchema = z.object({
  allowedModels: z.array(z.string()).optional(),
  allowedCombos: z.array(z.string()).optional(),
});

export type KeyScope = z.infer<typeof KeyScopeSchema>;

// ---------------------------------------------------------------------------
// OpenAI API Contract Constants & Field Sets (§6.14)
// ---------------------------------------------------------------------------

export const MAX_OUTPUT_TOKENS_CAP = 16384;
export const MAX_MESSAGES_COUNT = 200;
export const MAX_TOOLS_COUNT = 128;

export const FORWARDED_FIELDS = new Set([
  'model',
  'messages',
  'stream',
  'stream_options',
  'max_tokens',
  'max_completion_tokens',
  'temperature',
  'top_p',
  'stop',
  'presence_penalty',
  'frequency_penalty',
  'seed',
  'reasoning_effort',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'response_format',
  'n',
]);

export const IGNORED_AND_REPORTED_FIELDS = new Set(['user', 'store', 'metadata', 'service_tier']);

export const REJECTED_FIELDS = new Set([
  'logprobs',
  'top_logprobs',
  'logit_bias',
  'modalities',
  'audio',
  'prediction',
  'web_search_options',
  'functions',
  'function_call',
]);

// ---------------------------------------------------------------------------
// Chat Completion Message Schema
// ---------------------------------------------------------------------------

export const ChatMessagePartSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    text: z.string(),
  }),
  z.object({
    type: z.literal('image_url'),
    image_url: z.object({
      url: z.string(),
      detail: z.enum(['auto', 'low', 'high']).optional(),
    }),
  }),
]);

export const ChatMessageSchema = z.object({
  role: z.enum(['system', 'developer', 'user', 'assistant', 'tool']),
  content: z
    .union([z.string(), z.array(ChatMessagePartSchema)])
    .nullable()
    .optional(),
  name: z.string().optional(),
  tool_calls: z.array(z.record(z.unknown())).optional(),
  tool_call_id: z.string().optional(),
});

export type ChatMessage = z.infer<typeof ChatMessageSchema>;

// ---------------------------------------------------------------------------
// Chat Completion Tool Schema
// ---------------------------------------------------------------------------

export const ChatToolFunctionSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  parameters: z.record(z.unknown()).optional(),
  strict: z.boolean().optional(),
});

export const ChatToolSchema = z.object({
  type: z.literal('function'),
  function: ChatToolFunctionSchema,
});

export type ChatTool = z.infer<typeof ChatToolSchema>;

// ---------------------------------------------------------------------------
// Admin API Schemas (§6.12)
// ---------------------------------------------------------------------------

// Providers
export const CreateProviderAccountSchema = z.object({
  id: z.string().optional(),
  provider: z.string().min(1, 'Provider preset is required'),
  label: z.string().min(1, 'Label is required'),
  apiKey: z.string().optional(),
  authType: AuthTypeSchema.default('api_key').optional(),
  credentials: z.record(z.string()).optional(),
  maskedIdentity: z.string().optional(),
  priority: z.number().int().default(0),
  enabled: z.boolean().default(true),
});
export type CreateProviderAccountInput = z.infer<typeof CreateProviderAccountSchema>;

export const UpdateProviderAccountSchema = z.object({
  label: z.string().min(1).optional(),
  apiKey: z.string().min(1).optional(),
  priority: z.number().int().optional(),
  enabled: z.boolean().optional(),
  status: z.string().optional(),
  maskedIdentity: z.string().optional(),
});
export type UpdateProviderAccountInput = z.infer<typeof UpdateProviderAccountSchema>;

export const OrderAccountsSchema = z.object({
  accountIds: z.array(z.string()).min(1, 'Account IDs list is required'),
});
export type OrderAccountsInput = z.infer<typeof OrderAccountsSchema>;

export const BulkAccountsActionSchema = z.object({
  action: z.enum(['enable', 'disable', 'retest', 'delete']),
  accountIds: z.array(z.string()).min(1, 'At least one account ID is required'),
});
export type BulkAccountsActionInput = z.infer<typeof BulkAccountsActionSchema>;

// Models
export const CreateModelSchema = z.object({
  id: z.string().optional(),
  provider: z.string().min(1, 'Provider is required'),
  modelId: z.string().min(1, 'Model ID is required'),
  displayName: z.string().min(1, 'Display name is required'),
  contextLimit: z.number().int().positive().nullable().optional(),
  capabilities: ModelCapabilitiesSchema,
  enabled: z.boolean().default(true),
  visible: z.boolean().default(true).optional(),
  apiFormat: z.string().default('chat_completions').optional(),
  supportedEndpoints: z.array(z.string()).default(['chat']).optional(),
  source: z.string().default('manual'),
  priceInputPerMtok: z.number().min(0).nullable().optional(),
  priceOutputPerMtok: z.number().min(0).nullable().optional(),
  priceCurrency: z.string().default('USD').nullable().optional(),
  priceSource: z.string().nullable().optional(),
  maxOutputTokens: z.number().int().positive().nullable().optional(),
});
export type CreateModelInput = z.infer<typeof CreateModelSchema>;

export const UpdateModelSchema = z.object({
  displayName: z.string().min(1).optional(),
  contextLimit: z.number().int().positive().nullable().optional(),
  capabilities: ModelCapabilitiesSchema.optional(),
  enabled: z.boolean().optional(),
  visible: z.boolean().optional(),
  apiFormat: z.string().optional(),
  supportedEndpoints: z.array(z.string()).optional(),
  priceInputPerMtok: z.number().min(0).nullable().optional(),
  priceOutputPerMtok: z.number().min(0).nullable().optional(),
  priceCurrency: z.string().nullable().optional(),
  priceSource: z.string().nullable().optional(),
  maxOutputTokens: z.number().int().positive().nullable().optional(),
});
export type UpdateModelInput = z.infer<typeof UpdateModelSchema>;

export const CustomModelInputSchema = z.object({
  provider: z.string().min(1, 'Provider is required'),
  modelId: z.string().min(1, 'Model ID is required'),
  displayName: z.string().optional(),
  apiFormat: z.string().default('chat_completions'),
  endpoints: z.array(z.enum(['chat', 'embeddings'])).default(['chat']),
  vision: z.boolean().default(false),
  contextLimit: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
});
export type CustomModelInput = z.infer<typeof CustomModelInputSchema>;

export const ProviderSettingsSchema = z.object({
  autoFetchModels: z.boolean().optional(),
  autoSyncModels: z.boolean().optional(),
  autoHideFailedModels: z.boolean().optional(),
  noticeAck: z.record(z.boolean()).optional(),
});
export type ProviderSettingsInput = z.infer<typeof ProviderSettingsSchema>;

export const OAuthStartSchema = z.object({
  redirectUri: z.string().optional(),
});
export type OAuthStartInput = z.infer<typeof OAuthStartSchema>;

export const OAuthCompleteSchema = z.object({
  code: z.string().min(1, 'Authorization code is required'),
  state: z.string().min(1, 'OAuth state is required'),
});
export type OAuthCompleteInput = z.infer<typeof OAuthCompleteSchema>;

export const PlaygroundRequestSchema = z.object({
  provider: z.string().min(1, 'Provider is required'),
  modelId: z.string().min(1, 'Model ID is required'),
  messages: z.array(ChatMessageSchema).min(1, 'Messages must not be empty'),
  stream: z.boolean().default(false),
  max_tokens: z.number().int().positive().max(4096).default(1024).optional(),
  temperature: z.number().min(0).max(2).optional(),
});
export type PlaygroundRequestInput = z.infer<typeof PlaygroundRequestSchema>;

// Combos
export const ComboStrategySchema = z
  .enum([
    'fallback',
    'priority',
    'round_robin',
    'weighted',
    'least_in_flight',
    'p2c',
    'last_known_good',
    'cost_optimized',
    'context_optimized',
    'smart',
    'parallel_compare',
    'synthesis',
    'pipeline',
  ])
  .default('fallback');
export type ComboStrategy = z.infer<typeof ComboStrategySchema>;

export const ComboPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(10).default(3),
  deadlineMs: z.number().int().min(1000).max(300000).default(60000),
  ttftTimeoutMs: z.number().int().min(500).max(60000).default(15000),
  allowFallback: z.boolean().default(true),
  requiredCapabilities: z.array(z.string()).default([]),
  allowUnknownCapabilities: z.boolean().default(true),
});
export type ComboPolicyInput = z.infer<typeof ComboPolicySchema>;

export const ComboCandidateInputSchema = z.object({
  provider: z.string().min(1, 'Candidate provider is required'),
  modelId: z
    .string()
    .min(1, 'Candidate modelId is required')
    .refine((m) => !m.startsWith('combo/'), {
      message: 'Nested combos are forbidden: candidate cannot target another combo (Rule R-39)',
    }),
  group: z.string().default('main'),
  weight: z.number().int().min(1).max(1000).nullable().optional(),
  accountAllowlist: z.array(z.string()).nullable().optional(),
  settings: z.record(z.unknown()).nullable().optional(),
});
export type ComboCandidateInput = z.infer<typeof ComboCandidateInputSchema>;

export const ComboBudgetSchema = z.object({
  on_unknown_price: z.enum(['block', 'allow_and_flag']).default('block').optional(),
  max_cost_per_request: z.number().positive().nullable().optional(),
  max_tokens_per_request: z.number().int().positive().nullable().optional(),
  max_cost_per_window: z.number().positive().nullable().optional(),
  max_tokens_per_window: z.number().int().positive().nullable().optional(),
  window_seconds: z.number().int().positive().default(3600).optional(),
});
export type ComboBudgetConfig = z.infer<typeof ComboBudgetSchema>;

export const CreateComboSchema = z.object({
  id: z.string().optional(),
  name: z
    .string()
    .min(1, 'Name is required')
    .regex(/^[a-zA-Z0-9_-]+$/, 'Name must be alphanumeric with dashes or underscores'),
  description: z.string().nullable().optional(),
  enabled: z.boolean().default(true),
  strategy: ComboStrategySchema.default('fallback'),
  strategyConfig: z.record(z.unknown()).nullable().optional(),
  budget: z.record(z.unknown()).nullable().optional(),
  policy: ComboPolicySchema,
  candidates: z.array(ComboCandidateInputSchema).min(1, 'At least one candidate is required'),
});
export type CreateComboInput = z.infer<typeof CreateComboSchema>;

export const UpdateComboSchema = z.object({
  name: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9_-]+$/)
    .optional(),
  description: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  strategy: ComboStrategySchema.optional(),
  strategyConfig: z.record(z.unknown()).nullable().optional(),
  budget: z.record(z.unknown()).nullable().optional(),
  policy: ComboPolicySchema.optional(),
  candidates: z.array(ComboCandidateInputSchema).min(1, 'At least one candidate is required').optional(),
});
export type UpdateComboInput = z.infer<typeof UpdateComboSchema>;

export const SetComboCandidatesSchema = z.object({
  candidates: z.array(ComboCandidateInputSchema).min(1, 'At least one candidate is required'),
});
export type SetComboCandidatesInput = z.infer<typeof SetComboCandidatesSchema>;

export const ModelBenchmarkRatingSchema = z.object({
  modelId: z.string(),
  provider: z.string(),
  displayName: z.string(),
  arenaElo: z.number(),
  codingScore: z.number().optional(),
  reasoningScore: z.number().optional(),
  isFree: z.boolean(),
  priceInputPerMtok: z.number().nullable().optional(),
  priceOutputPerMtok: z.number().nullable().optional(),
  contextLength: z.number().optional(),
  releaseDate: z.string().optional(),
  strengths: z.array(z.string()).default([]),
});
export type ModelBenchmarkRating = z.infer<typeof ModelBenchmarkRatingSchema>;

export const ComboRearrangeCriterionSchema = z.enum([
  'highest_benchmark',
  'free_first',
  'pareto_optimal',
  'coding_performance',
  'reasoning_performance',
]);
export type ComboRearrangeCriterion = z.infer<typeof ComboRearrangeCriterionSchema>;

export const ComboRearrangeInputSchema = z.object({
  criterion: ComboRearrangeCriterionSchema.default('highest_benchmark'),
});
export type ComboRearrangeInput = z.infer<typeof ComboRearrangeInputSchema>;

export const ComboAutoDiscoverQuerySchema = z.object({
  freeOnly: z.coerce.boolean().optional(),
  minElo: z.coerce.number().optional(),
  provider: z.string().optional(),
});
export type ComboAutoDiscoverQuery = z.infer<typeof ComboAutoDiscoverQuerySchema>;

// Gateway Keys
export const CreateKeySchema = z.object({
  label: z.string().min(1, 'Key label is required'),
  scope: KeyScopeSchema.nullable().optional(),
  expiresAt: z.coerce.date().nullable().optional(),
});
export type CreateKeyInput = z.infer<typeof CreateKeySchema>;

export const RotateKeySchema = z.object({
  gracePeriodSeconds: z.number().int().min(0).max(2592000).default(0),
});
export type RotateKeyInput = z.infer<typeof RotateKeySchema>;

// Usage Queries
export const UsageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(), // encoded (ts,id)
  keyId: z.string().optional(),
  provider: z.string().optional(),
  status: z.coerce.number().int().optional(),
  errorCategory: z.string().optional(),
  comboId: z.string().optional(),
  strategy: z.string().optional(),
});
export type UsageQueryInput = z.infer<typeof UsageQuerySchema>;

export const UsageSummaryQuerySchema = z.object({
  comboId: z.string().optional(),
  strategy: z.string().optional(),
});
export type UsageSummaryQueryInput = z.infer<typeof UsageSummaryQuerySchema>;

export const UsageTimeseriesQuerySchema = z.object({
  granularity: z.enum(['day', 'week', 'month']).default('day'),
  comboId: z.string().optional(),
  strategy: z.string().optional(),
  provider: z.string().optional(),
});
export type UsageTimeseriesQueryInput = z.infer<typeof UsageTimeseriesQuerySchema>;

// ---------------------------------------------------------------------------
// OAuth Flow schemas (§6.3, Phase 16)
// ---------------------------------------------------------------------------

export const OAuthFlowTypeSchema = z.enum(['pkce', 'device']);
export type OAuthFlowType = z.infer<typeof OAuthFlowTypeSchema>;

export const OAuthFlowStatusSchema = z.enum([
  'pending',
  'connected',
  'denied',
  'expired',
  'cancelled',
  'failed',
  'aborted',
]);
export type OAuthFlowStatus = z.infer<typeof OAuthFlowStatusSchema>;

export const OAuthStartBodySchema = z.object({
  accountId: z.string().optional(),
});
export type OAuthStartBody = z.infer<typeof OAuthStartBodySchema>;

export const OAuthCompleteBodySchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
});
export type OAuthCompleteBody = z.infer<typeof OAuthCompleteBodySchema>;

export const OAuthFlowStatusResponseSchema = z.object({
  flowId: z.string(),
  status: OAuthFlowStatusSchema,
  accountId: z.string().optional(),
  maskedIdentity: z.string().optional(),
  error: z.string().optional(),
});
export type OAuthFlowStatusResponse = z.infer<typeof OAuthFlowStatusResponseSchema>;

