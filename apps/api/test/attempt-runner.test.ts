import { describe, expect, it } from 'vitest';
import { Secret } from '@manifold/shared';
import { getPreset } from '../src/providers/presets.js';
import { AttemptRunner, type AttemptParams } from '../src/services/attempt-runner.js';
import type { ClassifiedError, ProviderAdapter, UpstreamResult } from '../src/providers/types.js';
import type { RouteCandidate } from '../src/services/planner-types.js';
import type { DecryptedAccount } from '../src/snapshot/manager.js';

/**
 * Adapter whose chat always rejects with an upstream 401 and classifies the
 * failure as non-retryable auth_failed (the raw adapter-level semantics).
 * AttemptRunner must then escalate it to retryable so the executor fails over
 * to the next account (§6.7).
 */
class UnauthorizedAdapter implements ProviderAdapter {
  public readonly id = 'stub-401';

  public async chat(): Promise<UpstreamResult> {
    throw Object.assign(new Error('Upstream returned HTTP 401'), { statusCode: 401 });
  }

  public classifyError(): ClassifiedError {
    return { category: 'auth_failed', retryable: false, statusCode: 401, message: 'unauthorized' };
  }
}

function makeCandidate(authType: string): RouteCandidate {
  const account: DecryptedAccount = {
    id: 'acc_1',
    provider: 'openai',
    label: 'Account',
    credentials: Secret.from('secret-key'),
    encKeyVersion: 'v1',
    priority: 1,
    enabled: true,
    status: 'active',
    authType,
    lastCheckedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  return { provider: 'openai', modelId: 'gpt-4o', account, preset: getPreset('openai') };
}

function makeParams(candidate: RouteCandidate): AttemptParams {
  return {
    candidate,
    request: { model: 'openai/gpt-4o', messages: [{ role: 'user', content: 'hi' }] },
    remainingTimeMs: 5000,
    ttftTimeoutMs: 5000,
    requestSignal: new AbortController().signal,
  };
}

class NotFoundAdapter implements ProviderAdapter {
  public readonly id = 'stub-404';

  public async chat(): Promise<UpstreamResult> {
    throw Object.assign(new Error('Upstream returned HTTP 404'), { statusCode: 404 });
  }

  public classifyError(): ClassifiedError {
    return { category: 'client_error', retryable: false, statusCode: 404, message: 'model not found' };
  }
}

describe('AttemptRunner auth-failure and not-found classification', () => {
  it('marks a 401 on an api_key account as retryable so the executor fails over', async () => {
    const runner = new AttemptRunner(new UnauthorizedAdapter());
    const outcome = await runner.runAttempt(makeParams(makeCandidate('api_key')));

    expect(outcome.success).toBe(false);
    if (!outcome.success) {
      expect(outcome.classified.category).toBe('auth_failed');
      expect(outcome.classified.retryable).toBe(true);
    }
  });

  it('marks a 401 on an oauth2 account as retryable (background refresh is best-effort)', async () => {
    const runner = new AttemptRunner(new UnauthorizedAdapter());
    const outcome = await runner.runAttempt(makeParams(makeCandidate('oauth2_pkce')));

    expect(outcome.success).toBe(false);
    if (!outcome.success) {
      expect(outcome.classified.category).toBe('auth_failed');
      expect(outcome.classified.retryable).toBe(true);
    }
  });

  it('marks a 404 as retryable so the executor fails over to the next combo candidate', async () => {
    const runner = new AttemptRunner(new NotFoundAdapter());
    const outcome = await runner.runAttempt(makeParams(makeCandidate('api_key')));

    expect(outcome.success).toBe(false);
    if (!outcome.success) {
      expect(outcome.classified.category).toBe('client_error');
      expect(outcome.classified.statusCode).toBe(404);
      expect(outcome.classified.retryable).toBe(true);
    }
  });
});
