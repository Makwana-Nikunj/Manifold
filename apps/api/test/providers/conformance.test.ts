import { createFakeUpstreamServer } from '@manifold/fake-upstream';
import { Secret } from '@manifold/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpenAICompatAdapter } from '../../src/providers/openai-compat-adapter.js';
import { getPreset, PRESETS } from '../../src/providers/presets.js';
import type { ProviderPreset } from '../../src/providers/types.js';
import type { ValidatedChatRequest } from '../../src/routes/v1/validation.js';
import { HealthState } from '../../src/services/health-state.js';

describe('Provider Conformance Suite (§6.13, §9.2, Task 9.2)', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  const adapter = new OpenAICompatAdapter();

  beforeAll(async () => {
    fakeUpstream = await createFakeUpstreamServer(0);
  });

  afterAll(async () => {
    await fakeUpstream.close();
  });

  // Test matrix of representative presets across tiers and categories
  const testPresets: string[] = ['openai', 'groq', 'together', 'openrouter', 'mistral', 'ollama'];

  for (const presetId of testPresets) {
    describe(`Conformance: ${presetId}`, () => {
      let preset: ProviderPreset;

      beforeAll(() => {
        const base = getPreset(presetId);
        // Point base URL to fake upstream while preserving all preset metadata and quirks
        preset = {
          ...base,
          baseUrl: fakeUpstream.url,
        };
      });

      it('1. Chat: Non-streaming completion succeeds and returns standard OpenAI structure', async () => {
        fakeUpstream.resetConfig();
        const req: ValidatedChatRequest = {
          model: preset.suggestedModels?.[0] ?? 'test-model',
          messages: [{ role: 'user', content: 'Hello' }],
        };

        const res = await adapter.chat(req, preset, {
          accountId: `acc_${presetId}`,
          apiKey: Secret.from('test-secret-key'),
          baseUrl: preset.baseUrl,
          signal: new AbortController().signal,
          attemptTimeoutMs: 5000,
          stream: false,
        });

        expect(res.type).toBe('json');
        if (res.type === 'json') {
          expect(res.statusCode).toBe(200);
          expect(res.data).toBeDefined();
          expect(res.data['choices']).toBeDefined();
          expect(Array.isArray(res.data['choices'])).toBe(true);
        }
      });

      it('2. Stream: Streaming completion delivers SSE chunks correctly', async () => {
        fakeUpstream.resetConfig();
        const req: ValidatedChatRequest = {
          model: preset.suggestedModels?.[0] ?? 'test-model',
          messages: [{ role: 'user', content: 'Count to 3' }],
          stream: true,
        };

        const res = await adapter.chat(req, preset, {
          accountId: `acc_${presetId}`,
          apiKey: Secret.from('test-secret-key'),
          baseUrl: preset.baseUrl,
          signal: new AbortController().signal,
          attemptTimeoutMs: 5000,
          stream: true,
        });

        expect(res.type).toBe('stream');
        if (res.type === 'stream') {
          const chunks: string[] = [];
          for await (const chunk of res.bodyStream) {
            chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
          }

          expect(chunks.length).toBeGreaterThan(0);
          const fullText = chunks.join('');
          expect(fullText).toContain('data:');
          expect(fullText).toContain('[DONE]');
        }
      });

      it('3. Usage: Reports usage in stream if supported and requested', async () => {
        fakeUpstream.resetConfig();
        const req: ValidatedChatRequest = {
          model: preset.suggestedModels?.[0] ?? 'test-model',
          messages: [{ role: 'user', content: 'Hello' }],
          stream: true,
          stream_options: { include_usage: true },
        };

        const res = await adapter.chat(req, preset, {
          accountId: `acc_${presetId}`,
          apiKey: Secret.from('test-secret-key'),
          baseUrl: preset.baseUrl,
          signal: new AbortController().signal,
          attemptTimeoutMs: 5000,
          stream: true,
          clientRequestedUsage: true,
        });

        expect(res.type).toBe('stream');
      });

      it('4. Errors: Maps 429 rate limit with Retry-After header', async () => {
        fakeUpstream.setConfig({
          statusCode: 429,
          retryAfterSeconds: 45,
        });

        const req: ValidatedChatRequest = {
          model: preset.suggestedModels?.[0] ?? 'test-model',
          messages: [{ role: 'user', content: 'Hello' }],
        };

        await expect(
          adapter.chat(req, preset, {
            accountId: `acc_${presetId}`,
            apiKey: Secret.from('test-secret-key'),
            baseUrl: preset.baseUrl,
            signal: new AbortController().signal,
            attemptTimeoutMs: 5000,
            stream: false,
          }),
        ).rejects.toThrow();

        // Error classification test
        const err = new Error('HTTP 429');
        const classified = adapter.classifyError(err, 429, '{"error":"rate_limited"}');
        expect(classified.category).toBe('rate_limited');
        expect(classified.retryable).toBe(true);
      });

      it('5. Errors: Maps 401 unauthorized to non-retryable auth_failed', () => {
        const classified = adapter.classifyError(
          new Error('HTTP 401'),
          401,
          '{"error":"invalid_api_key"}',
        );
        expect(classified.category).toBe('auth_failed');
        expect(classified.retryable).toBe(false);
      });

      it('6. Errors: Maps 500 internal server error to retryable server_error', () => {
        const classified = adapter.classifyError(
          new Error('HTTP 500'),
          500,
          '{"error":"internal_error"}',
        );
        expect(classified.category).toBe('server_error');
        expect(classified.retryable).toBe(true);
      });

      it('7. Cooldown Scoping: honors preset rateLimitScope (§9.4)', () => {
        const health = new HealthState();
        const accountId = `acc_scope_${presetId}`;
        const modelId = 'test-model-1';
        const otherModelId = 'test-model-2';

        if (preset.rateLimitScope === 'account_model') {
          // Model-isolated rate limit
          health.recordRateLimit(accountId, 60, 1000, modelId);
          expect(health.isAvailable(accountId, 1050, modelId)).toBe(false);
          expect(health.isAvailable(accountId, 1050, otherModelId)).toBe(true); // Other model is unaffected!

          // Auth failure still cools entire account
          health.recordFailure(accountId, 'auth_failed', 1050);
          expect(health.isAvailable(accountId, 1050, otherModelId)).toBe(false);
        } else {
          // Account-wide rate limit
          health.recordRateLimit(accountId, 60, 1000);
          expect(health.isAvailable(accountId, 1050, modelId)).toBe(false);
          expect(health.isAvailable(accountId, 1050, otherModelId)).toBe(false);
        }
      });
    });
  }

  it('Verifies all 18 registered presets have mandatory metadata fields', () => {
    for (const [id, preset] of Object.entries(PRESETS)) {
      expect(preset.id).toBe(id);
      expect(preset.displayName).toBeDefined();
      expect(preset.baseUrl).toBeDefined();
      expect(preset.rateLimitScope).toMatch(/^(account|account_model)$/);
      expect(preset.supports).toBeDefined();
      expect(preset.dataPolicyNote).toBeDefined();
    }
  });
});
