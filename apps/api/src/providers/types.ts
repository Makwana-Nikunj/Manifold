import type { ProviderPreset, Secret } from '@manifold/shared';
import type { ValidatedChatRequest } from '../routes/v1/validation.js';

export type ErrorCategory =
  | 'rate_limited'
  | 'auth_failed'
  | 'client_error'
  | 'server_error'
  | 'timeout'
  | 'upstream_malformed_stream'
  | 'quota_exhausted'
  | 'needs_reauth'
  | 'unknown';

export interface ClassifiedError {
  category: ErrorCategory;
  retryable: boolean;
  message: string;
  statusCode?: number;
  retryAfterSeconds?: number;
}

export type RateLimitScope = 'account' | 'account_model' | 'model';

export type {
  AuthType,
  ConnectionMethod,
  CredentialField,
  CredentialLifecycle,
  InferenceProtocol,
  Notice,
  OAuthPresetConfig,
  PresetDefaultModel,
  PresetManifest,
  ProviderCategory,
  ProviderPreset,
  Readiness,
} from '@manifold/shared';

export interface PresetCapabilities {
  chat?: boolean;
  stream?: boolean;
  tools?: boolean;
  vision?: boolean;
  jsonMode?: boolean;
  params?: Record<string, boolean>;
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
