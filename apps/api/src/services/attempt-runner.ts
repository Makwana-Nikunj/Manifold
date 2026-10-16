import crypto from 'node:crypto';
import type { NewUsageStep } from '../db/schema.js';
import { OpenAICompatAdapter } from '../providers/openai-compat-adapter.js';
import type { ClassifiedError, ProviderAdapter } from '../providers/types.js';
import type { ValidatedChatRequest } from '../routes/v1/validation.js';
import type { Clock } from './clock.js';
import { systemClock } from './clock.js';
import {
  defaultAccountInFlightRegistry,
  type AccountInFlightRegistry,
} from './in-flight-registry.js';
import type { RouteCandidate } from './planner-types.js';

export const CONNECT_TIMEOUT_MS = 10_000;
export const MIN_ATTEMPT_BUDGET_MS = 2_000;

export interface AttemptRecord {
  provider: string;
  model: string;
  accountId?: string;
  status: number;
  latencyMs: number;
  error?: string;
}

export type AttemptResult =
  | {
      success: true;
      type: 'json';
      data: Record<string, unknown>;
      servingProvider: string;
      servingModel: string;
      latencyMs: number;
      ttftMs: null;
      tokensIn: number | null;
      tokensOut: number | null;
      record: AttemptRecord;
      stepUsage: NewUsageStep;
    }
  | {
      success: true;
      type: 'stream';
      iterator: AsyncIterator<Uint8Array | string>;
      firstChunk: IteratorResult<Uint8Array | string>;
      servingProvider: string;
      servingModel: string;
      latencyMs: number;
      ttftMs: number;
      tokensIn: number | null;
      tokensOut: number | null;
      record: AttemptRecord;
      stepUsage: NewUsageStep;
      attemptController: AbortController;
      cleanup: () => void;
    }
  | {
      success: false;
      error: unknown;
      classified: ClassifiedError;
      latencyMs: number;
      ttftMs: null;
      record: AttemptRecord;
      stepUsage: NewUsageStep;
    };

export interface AttemptParams {
  candidate: RouteCandidate;
  request: ValidatedChatRequest;
  remainingTimeMs: number;
  ttftTimeoutMs: number;
  requestSignal: AbortSignal;
  stepIndex?: number;
  role?: string;
  eventId?: string;
}

/**
 * AttemptRunner primitive (§6.4, §6.6, Task 8.7).
 * Encapsulates timeout calculation, abort linking, adapter invocation,
 * TTFT timing, pre-commit first chunk verification, error classification,
 * in-flight counter tracking, and per-step usage tracking.
 */
export class AttemptRunner {
  constructor(
    private adapter: ProviderAdapter = new OpenAICompatAdapter(),
    private clock: Clock = systemClock,
    private accountInFlight: AccountInFlightRegistry = defaultAccountInFlightRegistry,
  ) {}

  async runAttempt(params: AttemptParams): Promise<AttemptResult> {
    const {
      candidate,
      request,
      remainingTimeMs,
      ttftTimeoutMs,
      requestSignal,
      stepIndex = 0,
      role = 'candidate',
      eventId = '',
    } = params;

    const attemptStartTime = this.clock.now();
    const maxAttemptTime = request.stream ? ttftTimeoutMs : 45_000;
    const attemptTimeout = Math.min(CONNECT_TIMEOUT_MS, maxAttemptTime, remainingTimeMs);
    const attemptController = new AbortController();

    const timeoutId = setTimeout(() => {
      attemptController.abort(new Error('Attempt timeout'));
    }, attemptTimeout);
    timeoutId.unref();

    const onAbort = () => {
      attemptController.abort(requestSignal.reason);
    };
    requestSignal.addEventListener('abort', onAbort, { once: true });

    let inFlightDecremented = false;
    this.accountInFlight.increment(candidate.account.id);

    const cleanup = () => {
      clearTimeout(timeoutId);
      requestSignal.removeEventListener('abort', onAbort);
      if (!inFlightDecremented) {
        inFlightDecremented = true;
        this.accountInFlight.decrement(candidate.account.id);
      }
    };

    // Pre-flight OAuth expiry check (Rule R-66): fail immediately, fall back, trigger background refresh
    if (
      candidate.account.authType?.startsWith('oauth2_') &&
      candidate.account.expiresAt !== undefined &&
      candidate.account.expiresAt !== null &&
      candidate.account.expiresAt <= attemptStartTime
    ) {
      cleanup();
      void import('./oauth/index.js')
        .then(({ getOAuthRefresher }) => {
          getOAuthRefresher().triggerBackgroundRefresh(candidate.account.id);
        })
        .catch(() => {});

      const classified: ClassifiedError = {
        category: 'auth_failed',
        retryable: true,
        statusCode: 401,
        message: 'OAuth access token expired',
      };

      const record: AttemptRecord = {
        provider: candidate.provider,
        model: candidate.modelId,
        accountId: candidate.account.id,
        status: 401,
        latencyMs: 0,
        error: classified.message,
      };

      const stepUsage: NewUsageStep = {
        id: crypto.randomUUID(),
        eventId,
        stepIndex,
        role,
        provider: candidate.provider,
        modelId: candidate.modelId,
        accountId: candidate.account.id,
        status: 401,
        errorCategory: 'auth_failed',
        latencyMs: 0,
        ttftMs: null,
        tokensIn: null,
        tokensOut: null,
        costAmount: null,
        costBasis: null,
        createdAt: new Date(),
      };

      return {
        success: false,
        error: new Error('OAuth access token expired'),
        classified,
        latencyMs: 0,
        ttftMs: null,
        record,
        stepUsage,
      };
    }

    try {
      const result = await this.adapter.chat(request, candidate.preset, {
        accountId: candidate.account.id,
        apiKey: candidate.account.credentials,
        baseUrl: candidate.preset.baseUrl,
        signal: attemptController.signal,
        attemptTimeoutMs: attemptTimeout,
        stream: Boolean(request.stream),
        clientRequestedUsage: Boolean(request.stream_options?.include_usage),
        modelId: candidate.modelId,
      });

      if (result.type === 'json') {
        cleanup();
        const latencyMs = this.clock.now() - attemptStartTime;
        const rawUsage = result.data['usage'] as
          { prompt_tokens?: number; completion_tokens?: number } | undefined;

        const record: AttemptRecord = {
          provider: candidate.provider,
          model: candidate.modelId,
          accountId: candidate.account.id,
          status: 200,
          latencyMs,
        };

        const stepUsage: NewUsageStep = {
          id: crypto.randomUUID(),
          eventId,
          stepIndex,
          role,
          provider: candidate.provider,
          modelId: candidate.modelId,
          accountId: candidate.account.id,
          status: 200,
          errorCategory: null,
          latencyMs,
          ttftMs: null,
          tokensIn: rawUsage?.prompt_tokens ?? null,
          tokensOut: rawUsage?.completion_tokens ?? null,
          costAmount: null,
          costBasis: null,
          createdAt: new Date(),
        };

        return {
          success: true,
          type: 'json',
          data: result.data,
          servingProvider: result.servingProvider,
          servingModel: result.servingModel,
          latencyMs,
          ttftMs: null,
          tokensIn: rawUsage?.prompt_tokens ?? null,
          tokensOut: rawUsage?.completion_tokens ?? null,
          record,
          stepUsage,
        };
      }

      // Stream: await first chunk to establish TTFT before committing headers
      const iterator = result.bodyStream[Symbol.asyncIterator]();
      const firstChunk = await iterator.next();
      clearTimeout(timeoutId);

      const latencyMs = this.clock.now() - attemptStartTime;
      const ttftMs = latencyMs;

      const record: AttemptRecord = {
        provider: candidate.provider,
        model: candidate.modelId,
        accountId: candidate.account.id,
        status: 200,
        latencyMs,
      };

      const stepUsage: NewUsageStep = {
        id: crypto.randomUUID(),
        eventId,
        stepIndex,
        role,
        provider: candidate.provider,
        modelId: candidate.modelId,
        accountId: candidate.account.id,
        status: 200,
        errorCategory: null,
        latencyMs,
        ttftMs,
        tokensIn: null,
        tokensOut: null,
        costAmount: null,
        costBasis: null,
        createdAt: new Date(),
      };

      return {
        success: true,
        type: 'stream',
        iterator,
        firstChunk,
        servingProvider: result.servingProvider,
        servingModel: result.servingModel,
        latencyMs,
        ttftMs,
        tokensIn: null,
        tokensOut: null,
        record,
        stepUsage,
        attemptController,
        cleanup,
      };
    } catch (err) {
      cleanup();
      const latencyMs = this.clock.now() - attemptStartTime;
      const classified = this.adapter.classifyError(err);

      if (
        classified.category === 'auth_failed' ||
        classified.category === 'quota_exhausted' ||
        classified.statusCode === 401 ||
        classified.statusCode === 402 ||
        classified.statusCode === 403 ||
        classified.statusCode === 404
      ) {
        // §6.7: a 401/402/403/404 or quota exhaustion means THIS account's credential or quota is bad,
        // or this candidate's upstream model is unavailable on the provider, not that the call
        // shouldn't be retried against a DIFFERENT candidate/account of the same combo.
        // Marking it retryable lets the executor fail over to the next candidate.
        classified.retryable = true;

        // Only OAuth accounts carry a refreshable token worth refreshing.
        if (
          candidate.account.authType?.startsWith('oauth2_') &&
          (classified.statusCode === 401 || classified.statusCode === 403)
        ) {
          void import('./oauth/index.js')
            .then(({ getOAuthRefresher }) => {
              getOAuthRefresher().triggerBackgroundRefresh(candidate.account.id);
            })
            .catch(() => {});
        }
      }

      const record: AttemptRecord = {
        provider: candidate.provider,
        model: candidate.modelId,
        accountId: candidate.account.id,
        status: classified.statusCode ?? 500,
        latencyMs,
        error: classified.message,
      };

      const stepUsage: NewUsageStep = {
        id: crypto.randomUUID(),
        eventId,
        stepIndex,
        role,
        provider: candidate.provider,
        modelId: candidate.modelId,
        accountId: candidate.account.id,
        status: classified.statusCode ?? 500,
        errorCategory: classified.category,
        latencyMs,
        ttftMs: null,
        tokensIn: null,
        tokensOut: null,
        costAmount: null,
        costBasis: null,
        createdAt: new Date(),
      };

      return {
        success: false,
        error: err,
        classified,
        latencyMs,
        ttftMs: null,
        record,
        stepUsage,
      };
    }
  }
}

export const defaultAttemptRunner = new AttemptRunner();
