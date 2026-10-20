export interface HealthStatus {
  status: string;
  reason?: string;
  snapshot_age_ms?: number | null;
  config_stale?: boolean;
}

export interface Notice {
  type: 'data_policy' | 'terms' | 'quirk' | 'info';
  title: string;
  message: string;
}

export interface CredentialField {
  key: string;
  label: string;
  type: 'text' | 'password';
  required?: boolean;
  placeholder?: string;
  description?: string;
}

export interface ProviderPreset {
  id: string;
  displayName: string;
  name?: string;
  baseUrl: string;
  authHeader?: string;
  category: 'api_key' | 'oauth' | 'cloud' | 'compatible' | 'local';
  authType: 'api_key' | 'oauth2_pkce' | 'oauth2_device' | 'cloud_credentials' | 'none';
  readiness?: 'researched' | 'auth_implemented' | 'inference_verified' | 'ready' | 'terms_blocked' | 'deprecated';
  credentialFields: CredentialField[];
  endpoints: ('chat' | 'embeddings')[];
  tags: ('free_tier')[];
  notices: Notice[];
  docsUrl?: string;
  description?: string;
  suggestedModels: string[];
  manifest?: {
    schemaVersion?: number;
    connectionMethods?: string[];
    inference?: string;
    lifecycle?: string;
    readiness?: string;
    [key: string]: unknown;
  };
  quirks?: Record<string, unknown>;
  rateLimitScope?: 'account' | 'account_model' | 'model';
  supports?: {
    chat?: boolean;
    stream?: boolean;
    tools?: boolean;
    vision?: boolean;
    jsonMode?: boolean;
    params?: Record<string, boolean>;
  };
  discovery?: { modelsEndpoint: boolean };
  modelsDiscovery?: boolean;
  dataPolicyNote?: string;
  defaultModels?: Array<{
    modelId: string;
    displayName: string;
    contextLimit?: number;
    capabilities?: {
      chat: boolean | null;
      stream: boolean | null;
      tools: boolean | null;
      vision: boolean | null;
    };
  }>;
}

export interface ProviderAccount {
  id: string;
  provider: string;
  label: string;
  priority: number;
  enabled: boolean;
  status: string;
  authType?: string;
  maskedIdentity?: string;
  oauthMeta?: Record<string, unknown> | null;
  lastCheckedAt: string | null;
  lastTestAt?: string | null;
  lastTestStatus?: string | null;
  lastErrorCategory?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderSummaryItem {
  id: string;
  name: string;
  displayName: string;
  icon?: string;
  category: 'api_key' | 'oauth' | 'cloud' | 'compatible' | 'local';
  authType: 'api_key' | 'oauth2_pkce' | 'oauth2_device' | 'cloud_credentials' | 'none';
  readiness?: 'researched' | 'auth_implemented' | 'inference_verified' | 'ready' | 'terms_blocked' | 'deprecated';
  endpoints: ('chat' | 'embeddings')[];
  tags: ('free_tier')[];
  notices: Notice[];
  docsUrl?: string;
  description?: string;
  rateLimitScope?: string;
  supports?: Record<string, unknown>;
  discovery?: { modelsEndpoint: boolean };
  connectionCount: number;
  enabledConnectionCount: number;
  enabled: boolean;
  status: string;
  lastTestAt: string | null;
  lastTestStatus: string | null;
  lastErrorCategory: string | null;
  settings?: {
    autoFetchModels: boolean;
    autoSyncModels: boolean;
    autoHideFailedModels: boolean;
    noticeAck: Record<string, boolean> | null;
  } | null;
}

export interface ProvidersSummaryResponse {
  providers: ProviderSummaryItem[];
  categories: Record<string, { label: string; description: string; order: number }>;
  stats: {
    totalPresets: number;
    configuredPresets: number;
    categoryCounts: Record<string, { total: number; configured: number }>;
    tagCounts: Record<string, { total: number; configured: number }>;
  };
}

export interface ModelCapabilities {
  chat: boolean | null;
  stream: boolean | null;
  tools: boolean | null;
  vision: boolean | null;
}

export interface GatewayModel {
  id: string;
  provider: string;
  modelId: string;
  displayName: string;
  contextLimit: number | null;
  maxOutputTokens?: number | null;
  capabilities: ModelCapabilities;
  priceInputPerMtok?: number | null;
  priceOutputPerMtok?: number | null;
  priceCurrency?: string | null;
  priceSource?: string | null;
  enabled: boolean;
  visible?: boolean;
  apiFormat?: string;
  supportedEndpoints?: string[];
  source: string;
  lastTestAt?: string | null;
  lastTestStatus?: string | null;
  lastTestLatencyMs?: number | null;
  lastTestError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ComboPolicy {
  maxAttempts: number;
  deadlineMs: number;
  ttftTimeoutMs: number;
  allowFallback: boolean;
  requiredCapabilities: string[];
  allowUnknownCapabilities: boolean;
}

export interface ComboCandidate {
  id: string;
  comboId: string;
  position: number;
  provider: string;
  modelId: string;
  group?: string;
  weight?: number | null;
  accountAllowlist?: string[] | null;
  settings?: Record<string, unknown> | null;
}

export interface Combo {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  strategy?: string;
  strategyConfig?: Record<string, unknown> | null;
  budget?: Record<string, unknown> | null;
  policy: ComboPolicy;
  candidates: ComboCandidate[];
  createdAt: string;
  updatedAt: string;
}

export interface ApiKey {
  id: string;
  label: string;
  scope: {
    allowedModels?: string[];
    allowedCombos?: string[];
  } | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface UsageAttempt {
  provider: string;
  model: string;
  accountId?: string;
  status: number;
  latencyMs: number;
  error?: string;
}

export interface UsageEvent {
  id: string;
  ts: string;
  requestId: string;
  keyId: string | null;
  requested: string;
  selectedProvider: string;
  selectedModel: string;
  accountId: string | null;
  status: number;
  errorCategory: string | null;
  latencyMs: number;
  ttftMs: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  attempts: UsageAttempt[];
  fallbackCount: number;
  comboId?: string | null;
  strategy?: string | null;
  upstreamCalls?: number;
  costAmount?: number | null;
  costCurrency?: string | null;
  costBasis?: 'actual' | 'estimate' | 'unknown' | null;
}

export interface UsageStep {
  id: string;
  eventId: string;
  stepIndex: number;
  role: string;
  provider: string;
  modelId: string;
  accountId: string | null;
  status: number;
  errorCategory: string | null;
  latencyMs: number;
  ttftMs: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costAmount: number | null;
  costBasis: string | null;
  createdAt: string;
}

export interface UsageSummary {
  totalRequests: number;
  successfulRequests: number;
  errorRequests: number;
  errorRate: number;
  totalTokensIn: number;
  totalTokensOut: number;
  p50LatencyMs: number;
  p90LatencyMs: number;
  p95LatencyMs: number;
  totalCost: number;
  costCurrency: string;
  unknownCostCalls: number;
}

export interface UsageTimeseriesModelStats {
  model: string;
  provider: string;
  requests: number;
  tokens: number;
  tokensIn: number;
  tokensOut: number;
}

export interface UsageTimeseriesBucket {
  period: string;
  totalRequests: number;
  totalTokens: number;
  tokensIn: number;
  tokensOut: number;
  models: UsageTimeseriesModelStats[];
}

export interface UsageTimeseriesResponse {
  granularity: 'day' | 'week' | 'month';
  buckets: UsageTimeseriesBucket[];
}

export interface SystemSettings {
  config_version: number;
  environment: string;
  snapshot: {
    version: number;
    loadedAt: string | null;
    stale: boolean;
    staleSince: string | null;
  };
}

export interface ActiveServingRequest {
  id: string;
  provider: string;
  model: string;
  startedAt: number;
  tokensIn?: number | null;
  tokensOut?: number | null;
  ttftMs?: number | null;
  status: 'serving' | 'streaming' | 'completed' | 'error';
  updatedAt: number;
}

export interface ActiveRequestsResponse {
  active: ActiveServingRequest[];
  recent: ActiveServingRequest[];
}

export interface DiscoveredModelRecommendation {
  provider: string;
  modelId: string;
  displayName: string;
  arenaElo: number;
  codingScore?: number;
  reasoningScore?: number;
  isFree: boolean;
  priceInputPerMtok: number | null;
  priceOutputPerMtok: number | null;
  contextLength?: number;
  reason: string;
  tags: string[];
  alreadyInCombo: boolean;
}

export interface ComboDiscoveryResult {
  comboId: string;
  comboName: string;
  currentCandidatesCount: number;
  currentAvgElo: number;
  currentFreeCount: number;
  recommendations: DiscoveredModelRecommendation[];
  topFreeModels: DiscoveredModelRecommendation[];
  topBenchmarkModels: DiscoveredModelRecommendation[];
}
