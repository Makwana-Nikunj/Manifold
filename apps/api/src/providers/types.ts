import type { Secret } from '@manifold/shared';
import type { ValidatedChatRequest } from '../routes/v1/validation.js';

export type ErrorCategory =
  | 'rate_limited'
  | 'auth_failed'
  | 'client_error'
  | 'server_error'
  | 'timeout'
  | 'upstream_malformed_stream'
  | 'unknown';

export interface ClassifiedError {
  category: ErrorCategory;
  retryable: boolean;
  message: string;
  statusCode?: number;
  retryAfterSeconds?: number;
}

export type RateLimitScope = 'account' | 'account_model';

export interface PresetCapabilities {
  chat?: boolean;
  stream?: boolean;
  tools?: boolean;
  vision?: boolean;
  jsonMode?: boolean;
}

export interface PresetDefaultModel {
  modelId: string;
  displayName: string;
  contextLimit?: number;
  maxOutputTokens?: number;
  capabilities: {
    chat: boolean | null;
    stream: boolean | null;
    tools: boolean | null;
    vision: boolean | null;
  };
  pricing?: {
    inputPerMtok?: number;
    outputPerMtok?: number;
    currency?: string;
  };
}

export interface ProviderPreset {
  id: string;
  displayName: string;
  baseUrl: string;
  authHeader?: 'bearer' | 'x-api-key' | 'none';
  category?: 'cloud' | 'local' | 'compatible';
  description?: string;
  rateLimitScope?: RateLimitScope;
  supports?: PresetCapabilities;
  dataPolicyNote?: string;
  modelsDiscovery?: boolean;
  defaultModels?: PresetDefaultModel[];
  quirks?: {
    noStreamOptions?: boolean;
    noDeveloperRole?: boolean;
    noReasoningEffort?: boolean;
  };
  suggestedModels?: string[];
}

export interface CallContext {
  accountId: string;
  apiKey: Secret;
  baseUrl: string;
  signal: AbortSignal;
  attemptTimeoutMs: number;
  firstTokenTimeoutMs?: number;
  stream: boolean;
  clientRequestedUsage?: boolean;
  modelId?: string;
  onCommit?: (servingProvider: string, servingModel: string) => void;
}

export interface JsonUpstreamResult {
  type: 'json';
  statusCode: number;
  data: Record<string, unknown>;
  servingProvider: string;
  servingModel: string;
}

export interface StreamUpstreamResult {
  type: 'stream';
  statusCode: number;
  bodyStream: AsyncIterable<Uint8Array | string>;
  servingProvider: string;
  servingModel: string;
}

export type UpstreamResult = JsonUpstreamResult | StreamUpstreamResult;

export interface ProviderAdapter {
  id: string;
  chat(
    req: ValidatedChatRequest,
    preset: ProviderPreset,
    ctx: CallContext,
  ): Promise<UpstreamResult>;
  classifyError(err: unknown, statusCode?: number, responseBody?: string): ClassifiedError;
}
