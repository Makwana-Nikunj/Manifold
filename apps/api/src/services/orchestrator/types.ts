import type { ValidatedChatRequest } from '../../routes/v1/validation.js';
import type { ConfigSnapshot } from '../../snapshot/manager.js';
import type { HealthState } from '../health-state.js';
import type { AttemptResult } from '../attempt-runner.js';

export interface OrchestratorStepResult {
  stepIndex: number;
  role: string;
  provider: string;
  modelId: string;
  accountId: string;
  status: number;
  latencyMs: number;
  ttftMs?: number | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  costAmount: number | null;
  costBasis: 'actual' | 'estimate' | 'unknown';
  error?: string;
  content?: string;
  finishReason?: string;
}

export interface RunContext {
  comboId: string;
  comboName: string;
  strategy: string;
  strategyConfig?: Record<string, unknown> | null;
  request: ValidatedChatRequest;
  snapshot: ConfigSnapshot;
  health: HealthState;
  globalDeadline: number;
  requestSignal: AbortSignal;
  now: number;
  rootAbortController: AbortController;
  keyId?: string | null;
  stream?: boolean;
}

export interface OrchestratorRunResult {
  status: 'completed' | 'partial_failure' | 'failed';
  steps: OrchestratorStepResult[];
  outputContent?: string;
  outputFormat?: 'text' | 'json';
  totalLatencyMs: number;
  servingProvider: string;
  servingModel: string;
  finalData?: unknown;
  streamOutcome?: Extract<AttemptResult, { type: 'stream' }>;
}

export interface Orchestrator {
  readonly name: string;
  run(ctx: RunContext): Promise<OrchestratorRunResult>;
}
