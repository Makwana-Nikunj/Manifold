import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@manifold/shared';
import { GatewayError } from '../../src/middleware/gateway-error.js';
import { validateChatCompletionRequest } from '../../src/routes/v1/validation.js';

describe('OpenAI API Contract Validation (§6.14 & Task 3.0)', () => {
  it('validates minimal valid request', () => {
    const input = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
    };

    const { request, ignoredFields } = validateChatCompletionRequest(input);
    expect(request.model).toBe('openai/gpt-4o');
    expect(request.messages).toHaveLength(1);
    expect(ignoredFields).toEqual([]);
  });

  it('validates full request with all forwarded fields', () => {
    const input = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
      stream: false,
      temperature: 0.7,
      top_p: 0.9,
      max_tokens: 1000,
      presence_penalty: 0.5,
      frequency_penalty: -0.5,
      seed: 42,
      stop: ['STOP'],
      n: 1,
    };

    const { request, ignoredFields } = validateChatCompletionRequest(input);
    expect(request.temperature).toBe(0.7);
    expect(request.max_tokens).toBe(1000);
    expect(request.seed).toBe(42);
    expect(ignoredFields).toEqual([]);
  });

  it('captures ignored fields and strips them from forwarded object', () => {
    const input = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
      user: 'alice-123',
      store: true,
      metadata: { env: 'prod' },
      service_tier: 'default',
    };

    const { request, ignoredFields } = validateChatCompletionRequest(input);
    expect(ignoredFields.sort()).toEqual(['metadata', 'service_tier', 'store', 'user']);
    expect((request as Record<string, unknown>)['user']).toBeUndefined();
    expect((request as Record<string, unknown>)['metadata']).toBeUndefined();
  });

  it('rejects explicitly rejected fields with HTTP 400 and param set', () => {
    const rejectedFields = [
      'logprobs',
      'top_logprobs',
      'logit_bias',
      'modalities',
      'audio',
      'prediction',
      'web_search_options',
    ];

    for (const field of rejectedFields) {
      const input = {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Hello' }],
        [field]: true,
      };

      try {
        validateChatCompletionRequest(input);
        expect.fail(`Should have rejected field: ${field}`);
      } catch (err) {
        const gErr = err as GatewayError;
        expect(gErr.status).toBe(400);
        expect(gErr.param).toBe(field);
        expect(gErr.code).toBe(ErrorCode.UNSUPPORTED_PARAMETER);
      }
    }
  });

  it('rejects deprecated functions and function_call with helpful hint', () => {
    const input = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
      functions: [{ name: 'get_weather' }],
    };

    try {
      validateChatCompletionRequest(input);
      expect.fail('Should have rejected functions');
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(400);
      expect(gErr.param).toBe('functions');
      expect(gErr.message).toContain('tools');
    }
  });

  it('rejects unknown fields with HTTP 400 and param set', () => {
    const input = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
      unsupported_custom_key: 'foo',
    };

    try {
      validateChatCompletionRequest(input);
      expect.fail('Should have rejected unknown field');
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(400);
      expect(gErr.param).toBe('unsupported_custom_key');
      expect(gErr.code).toBe(ErrorCode.INVALID_REQUEST);
    }
  });

  it('rejects max_tokens above cap (16,384) without clamping', () => {
    const input = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
      max_tokens: 20000,
    };

    try {
      validateChatCompletionRequest(input);
      expect.fail('Should have rejected max_tokens > 16384');
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(400);
      expect(gErr.param).toBe('max_tokens');
      expect(gErr.message).toContain('16384');
    }
  });

  it('rejects conflicting max_tokens and max_completion_tokens', () => {
    const input = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
      max_tokens: 1000,
      max_completion_tokens: 2000,
    };

    try {
      validateChatCompletionRequest(input);
      expect.fail('Should have rejected conflicting max_tokens');
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(400);
      expect(gErr.param).toBe('max_tokens');
      expect(gErr.message).toContain('different values');
    }
  });

  it('rejects n > 1', () => {
    const input = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
      n: 2,
    };

    try {
      validateChatCompletionRequest(input);
      expect.fail('Should have rejected n > 1');
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(400);
      expect(gErr.param).toBe('n');
      expect(gErr.message).toContain('Only n=1 is supported');
    }
  });

  it('validates stream_options allowing only include_usage', () => {
    const valid = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
      stream: true,
      stream_options: { include_usage: true },
    };
    const result = validateChatCompletionRequest(valid);
    expect(result.request.stream_options?.include_usage).toBe(true);

    const invalid = {
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Hello' }],
      stream: true,
      stream_options: { extra_unknown_opt: true },
    };
    expect(() => validateChatCompletionRequest(invalid)).toThrowError(GatewayError);
  });
});
