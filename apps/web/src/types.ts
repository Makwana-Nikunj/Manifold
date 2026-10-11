export interface HealthStatus {
  status: string;
  reason?: string;
  snapshot_age_ms?: number | null;
  config_stale?: boolean;
}

export interface ProviderPreset {
  id: string;
  displayName: string;
  baseUrl: string;
  authHeader: string;
  category?: 'cloud' | 'local' | 'compatible';
  description?: string;
  suggestedModels: string[];
  quirks?: Record<string, unknown>;
  rateLimitScope?: 'account' | 'account_model';
  supports?: {
    chat?: boolean;
    stream?: boolean;
    tools?: boolean;
    vision?: boolean;
    jsonMode?: boolean;
  };
  dataPolicyNote?: string;
  modelsDiscovery?: boolean;
  defaultModels?: Array<{
    modelId: string;
    displayName: string;
    contextLimit?: number;
    capabilities: {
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
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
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
  source: string;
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
