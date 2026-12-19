import { request as undiciRequest } from 'undici';
import type { ValidatedChatRequest } from '../routes/v1/validation.js';
import type {
  CallContext,
  ClassifiedError,
  ProviderAdapter,
  ProviderPreset,
  UpstreamResult,
} from './types.js';
import { extractAccountApiKey } from '../services/credentials/oauth-strategy.js';
import {
  ensureAntigravityProjectAssigned,
  persistDiscoveredAntigravityProjectId,
} from '../services/oauth/drivers/antigravity-onboarding.js';
import {
  getAntigravityInferenceUrl,
  buildAntigravityHeaders,
  resolveAntigravityModelAlias,
  ANTIGRAVITY_USER_AGENT,
  ANTIGRAVITY_API_CLIENT_HEADER,
} from '../services/oauth/drivers/antigravity-config.js';

const MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MB
const PREAMBLE_MAX_EVENTS = 8;
const PREAMBLE_MAX_BYTES = 16 * 1024; // 16 KB

interface SseChunkDelta {
  content?: string | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
  tool_calls?: unknown[];
}

interface SseChunkChoice {
  delta?: SseChunkDelta;
  finish_reason?: string | null;
}

interface SseChunkPayload {
  choices?: SseChunkChoice[];
  usage?: Record<string, unknown> | null;
}

/**
 * Checks whether an SSE event contains the first meaningful completion content.
 * §6.6: content, reasoning delta, tool-call delta, or finish_reason.
 */
function isMeaningfulEvent(payload: SseChunkPayload): boolean {
  if (!payload.choices || payload.choices.length === 0) {
    return false;
  }

  const choice = payload.choices[0];
  if (!choice) return false;

  if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
    return true;
  }

  const delta = choice.delta;
  if (!delta) return false;

  if (typeof delta.content === 'string' && delta.content.length > 0) {
    return true;
  }

  if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
    return true;
  }

  if (typeof delta.reasoning === 'string' && delta.reasoning.length > 0) {
    return true;
  }

  if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
    return true;
  }

  return false;
}

export class UpstreamHttpError extends Error {
  public readonly statusCode: number;
  public readonly body?: Record<string, unknown>;
  public readonly rawText?: string;
  public readonly isErrorPayload?: boolean;

  constructor(
    message: string,
    options: {
      statusCode: number;
      body?: Record<string, unknown>;
      rawText?: string;
      isErrorPayload?: boolean;
    },
  ) {
    super(message);
    this.name = 'UpstreamHttpError';
    this.statusCode = options.statusCode;
    this.body = options.body;
    this.rawText = options.rawText;
    this.isErrorPayload = options.isErrorPayload;
  }
}

export function convertMessageContentToAntigravityParts(
  content: unknown,
): Array<Record<string, unknown>> {
  if (typeof content === 'string') {
    return [{ text: content }];
  }

  if (Array.isArray(content)) {
    const parts: Array<Record<string, unknown>> = [];
    for (const rawPart of content) {
      if (!rawPart || typeof rawPart !== 'object') continue;
      const part = rawPart as Record<string, unknown>;
      if (part['type'] === 'text' && typeof part['text'] === 'string') {
        parts.push({ text: part['text'] });
      } else if (part['type'] === 'image_url' && part['image_url'] && typeof part['image_url'] === 'object') {
        const url = (part['image_url'] as { url?: unknown }).url;
        if (typeof url === 'string') {
          const match = /^data:([^;]+);base64,(.+)$/s.exec(url);
          if (match?.[1] && match[2]) {
            parts.push({
              inlineData: {
                mimeType: match[1],
                data: match[2],
              },
            });
          } else {
            parts.push({ text: url });
          }
        }
      }
    }
    return parts.length > 0 ? parts : [{ text: '' }];
  }

  return [{ text: JSON.stringify(content ?? '') }];
}

export class OpenAICompatAdapter implements ProviderAdapter {
  public readonly id = 'openai-compat';

  public async chat(
    req: ValidatedChatRequest,
    preset: ProviderPreset,
    ctx: CallContext,
  ): Promise<UpstreamResult> {
    const servingProvider = preset.id;
    const servingModel =
      ctx.modelId ??
      (req.model.includes('/') ? req.model.slice(req.model.indexOf('/') + 1) : req.model);

    // 1. Prepare request body according to preset quirks
    const outboundBody: Record<string, unknown> = { ...req };
    outboundBody['model'] = servingModel;

    // Role mapping quirk
    if (preset.quirks?.['noDeveloperRole'] && Array.isArray(outboundBody['messages'])) {
      outboundBody['messages'] = (
        outboundBody['messages'] as Array<{ role: string; [key: string]: unknown }>
      ).map((m) => (m.role === 'developer' ? { ...m, role: 'system' } : m));
    }

    // Reasoning effort quirk
    if (preset.quirks?.['noReasoningEffort']) {
      delete outboundBody['reasoning_effort'];
    }

    // Always request usage upstream for streaming metering (§6.6)
    if (req.stream && !preset.quirks?.['noStreamOptions']) {
      outboundBody['stream_options'] = { include_usage: true };
    }

    // 2. Prepare headers
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: req.stream ? 'text/event-stream' : 'application/json',
    };

    const rawSecretStr = ctx.apiKey.unwrap();
    const rawApiKey = extractAccountApiKey(rawSecretStr);
    if (preset.authHeader === 'x-api-key') {
      headers['x-api-key'] = rawApiKey;
    } else {
      headers['Authorization'] = `Bearer ${rawApiKey}`;
    }

    let targetUrl = `${preset.baseUrl.replace(/\/$/, '')}/chat/completions`;
    let dispatchBody: Record<string, unknown> = outboundBody;

    if (servingProvider === 'antigravity') {
      // Resolve model alias (e.g. gemini-3.7-flash → gemini-3.7-flash-tiered)
      const resolvedModel = resolveAntigravityModelAlias(servingModel);

      headers['User-Agent'] = ANTIGRAVITY_USER_AGENT;
      headers['X-Goog-Api-Client'] = ANTIGRAVITY_API_CLIENT_HEADER;

      let projectId: string | null = null;
      try {
        const parsed = JSON.parse(rawSecretStr);
        if (parsed.providerData?.projectId) {
          projectId = parsed.providerData.projectId as string;
        }
      } catch {}

      // Fix #8491: discover projectId via loadCodeAssist if missing, then
      // persist it so subsequent requests don't need re-discovery.
      if (!projectId && rawApiKey) {
        try {
          const bootstrap = await ensureAntigravityProjectAssigned(
            rawApiKey,
            AbortSignal.timeout(8000),
          );
          if (bootstrap.projectId) {
            projectId = bootstrap.projectId;
            // Best-effort persist — never block the request
            if (ctx.accountId) {
              void persistDiscoveredAntigravityProjectId(ctx.accountId, projectId).catch(() => {});
            }
          }
        } catch {}
      }

      if (!projectId && process.env['GOOGLE_CLOUD_PROJECT']) {
        projectId = process.env['GOOGLE_CLOUD_PROJECT'];
      }

      const convertedContents = Array.isArray(outboundBody['messages'])
        ? (outboundBody['messages'] as Array<{ role: string; content?: unknown }>).map((m) => ({
            role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user',
            parts: convertMessageContentToAntigravityParts(m.content),
          }))
        : [];

      // Use centralized URL config — daily-cloudcode-pa first for inference
      targetUrl = getAntigravityInferenceUrl(Boolean(req.stream));

      dispatchBody = {
        ...(projectId ? { project: projectId } : {}),
        model: resolvedModel,
        request: {
          contents: convertedContents,
          generationConfig: {
            temperature: typeof req.temperature === 'number' ? req.temperature : undefined,
            maxOutputTokens: typeof req.max_tokens === 'number' ? req.max_tokens : undefined,
            topP: typeof req.top_p === 'number' ? req.top_p : undefined,
          },
        },
      };
    }

    // 3. Dispatch HTTP request with undici
    const response = await undiciRequest(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(dispatchBody),
      signal: ctx.signal,
    });

    const statusCode = response.statusCode;

    // 4. Handle non-streaming responses
    if (!req.stream) {
      const rawText = await response.body.text();
      if (rawText.length > MAX_RESPONSE_BYTES) {
        throw new Error(`Response size exceeded 10 MB limit (${rawText.length} bytes)`);
      }

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        throw new Error(
          `Upstream returned non-JSON body on HTTP ${statusCode}: ${rawText.slice(0, 200)}`,
        );
      }

      if (statusCode < 200 || statusCode >= 300) {
        throw new UpstreamHttpError(`Upstream returned HTTP ${statusCode}`, {
          statusCode,
          body: parsed,
          rawText,
        });
      }

      if (parsed['error']) {
        throw new UpstreamHttpError('Upstream returned error payload inside HTTP 200', {
          statusCode: 200,
          body: parsed,
          rawText,
          isErrorPayload: true,
        });
      }

      if (
        servingProvider === 'antigravity' &&
        (parsed['response'] || parsed['candidates'])
      ) {
        const responseData =
          (parsed['response'] as Record<string, unknown> | undefined) ?? parsed;
        const candidates =
          (responseData['candidates'] as Array<Record<string, unknown>>) || [];
        const firstCandidate = candidates[0];
        const contentObj = firstCandidate?.['content'] as
          | Record<string, unknown>
          | undefined;
        const parts =
          (contentObj?.['parts'] as Array<Record<string, unknown>>) || [];
        const candidateText = parts
          .map((p) => (p['text'] as string) || '')
          .join('');
        const usageMetadata = responseData['usageMetadata'] as
          | Record<string, unknown>
          | undefined;
        const finishReasonRaw = firstCandidate?.['finishReason'] as
          | string
          | undefined;
        const finishReason =
          finishReasonRaw?.toLowerCase() === 'stop'
            ? 'stop'
            : (finishReasonRaw?.toLowerCase() ?? 'stop');

        parsed = {
          id: `chatcmpl-${crypto.randomUUID()}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: servingModel,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: candidateText,
              },
              finish_reason: finishReason,
            },
          ],
          usage: {
            prompt_tokens: (usageMetadata?.['promptTokenCount'] as number) || 1,
            completion_tokens:
              (usageMetadata?.['candidatesTokenCount'] as number) || 1,
            total_tokens: (usageMetadata?.['totalTokenCount'] as number) || 2,
          },
        };
      }

      if (parsed['model'] !== undefined) {
        parsed['model'] = servingModel;
      }

      ctx.onCommit?.(servingProvider, servingModel);

      return {
        type: 'json',
        statusCode,
        data: parsed,
        servingProvider,
        servingModel,
      };
    }

    // 5. Handle streaming responses with preamble buffer and commit semantics
    if (statusCode < 200 || statusCode >= 300) {
      const errText = await response.body.text();
      throw new UpstreamHttpError(`Upstream streaming returned HTTP ${statusCode}`, {
        statusCode,
        rawText: errText,
      });
    }

    const generator = this.processStream(response.body, servingProvider, servingModel, ctx);

    return {
      type: 'stream',
      statusCode: 200,
      bodyStream: generator,
      servingProvider,
      servingModel,
    };
  }

  private async *processStream(
    bodyStream: AsyncIterable<Uint8Array | string>,
    _servingProvider: string,
    _servingModel: string,
    ctx: CallContext,
  ): AsyncIterable<string> {
    let committed = false;
    let preambleEventsCount = 0;
    let preambleBytesCount = 0;
    const preambleBuffer: string[] = [];
    let buffer = '';

    const decoder = new TextDecoder('utf-8');

    for await (const chunk of bodyStream) {
      const chunkText = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      buffer += chunkText.replaceAll('\r\n', '\n');

      let eventEndIdx: number;
      while ((eventEndIdx = buffer.indexOf('\n\n')) !== -1) {
        let rawEvent = buffer.slice(0, eventEndIdx);
        buffer = buffer.slice(eventEndIdx + 2);

        const trimmed = rawEvent.trim();
        if (trimmed === '') {
          continue;
        }

        // Forward SSE comments only after commit (keep-alives)
        if (trimmed.startsWith(':')) {
          if (committed) {
            yield `${rawEvent}\n\n`;
          }
          continue;
        }

        // Extract data content from event lines
        const lines = rawEvent.split('\n');
        const dataLines: string[] = [];
        for (const line of lines) {
          const lTrim = line.trim();
          if (lTrim.startsWith('data:')) {
            dataLines.push(lTrim.slice(5).trim());
          }
        }

        if (dataLines.length === 0) {
          if (committed) {
            yield `${rawEvent}\n\n`;
          }
          continue;
        }

        let dataContent = dataLines.join('\n');

        // End of stream marker
        if (dataContent === '[DONE]') {
          if (!committed) {
            committed = true;
            for (const item of preambleBuffer) {
              yield item;
            }
          }
          yield 'data: [DONE]\n\n';
          return;
        }

        if (_servingProvider === 'antigravity' && (dataContent.includes('"response"') || dataContent.includes('"candidates"'))) {
          try {
            const raw = JSON.parse(dataContent) as Record<string, unknown>;
            const resp = (raw['response'] as Record<string, unknown> | undefined) ?? raw;
            const candidates = resp?.['candidates'] as Array<Record<string, unknown>> | undefined;
            if (candidates && candidates.length > 0) {
              const c = candidates[0];
              const contentObj = c?.['content'] as Record<string, unknown> | undefined;
              const parts = (contentObj?.['parts'] as Array<Record<string, unknown>>) || [];
              const text = parts.map((p) => (p['text'] as string) || '').join('');
              const finishReason = c?.['finishReason'] === 'STOP' ? 'stop' : (c?.['finishReason'] ? String(c['finishReason']).toLowerCase() : null);
              const normalized = {
                id: `chatcmpl-${crypto.randomUUID()}`,
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: _servingModel,
                choices: [
                  {
                    index: 0,
                    delta: { content: text },
                    finish_reason: finishReason,
                  },
                ],
              };
              dataContent = JSON.stringify(normalized);
              rawEvent = `data: ${dataContent}`;
            }
          } catch {}
        }

        let parsedPayload: SseChunkPayload | null = null;
        try {
          parsedPayload = JSON.parse(dataContent) as SseChunkPayload;
        } catch {
          if (!committed) {
            throw new Error(`Upstream sent malformed SSE JSON: ${dataContent}`);
          }
        }

        if (!committed) {
          if (parsedPayload && isMeaningfulEvent(parsedPayload)) {
            // Commit point reached!
            committed = true;

            // Flush buffered pre-commit preamble events
            for (const bufferedItem of preambleBuffer) {
              yield bufferedItem;
            }
            preambleBuffer.length = 0;

            yield `${rawEvent}\n\n`;
          } else {
            // Hold non-meaningful event in preamble buffer
            preambleEventsCount++;
            preambleBytesCount += rawEvent.length;

            if (
              preambleEventsCount >= PREAMBLE_MAX_EVENTS ||
              preambleBytesCount >= PREAMBLE_MAX_BYTES
            ) {
              throw new Error(
                `Preamble overflow: ${preambleEventsCount} non-meaningful events or ${preambleBytesCount} bytes without content`,
              );
            }

            preambleBuffer.push(`${rawEvent}\n\n`);
          }
        } else {
          // After commit: strip unrequested usage chunk
          if (
            !ctx.clientRequestedUsage &&
            parsedPayload?.usage &&
            (!parsedPayload.choices || parsedPayload.choices.length === 0)
          ) {
            continue;
          }

          yield `${rawEvent}\n\n`;
        }
      }
    }

    if (!committed && preambleBuffer.length > 0) {
      committed = true;
      for (const item of preambleBuffer) {
        yield item;
      }
    }
  }

  public classifyError(err: unknown, statusCode?: number, responseBody?: string): ClassifiedError {
    const errorObj = (typeof err === 'object' && err !== null ? err : {}) as {
      statusCode?: number;
      message?: string;
      rawText?: string;
      body?: Record<string, unknown>;
      name?: string;
    };

    const status = statusCode ?? errorObj.statusCode;
    let message: string;
    if (typeof err === 'string') {
      message = err;
    } else {
      message =
        errorObj.message ?? responseBody ?? errorObj.rawText ?? errorObj.name ?? 'Upstream error';
    }

    if (message.includes('Preamble overflow')) {
      return {
        category: 'upstream_malformed_stream',
        retryable: true,
        message,
      };
    }

    const lower = message.toLowerCase();
    const respBodyLower = (responseBody ?? '').toLowerCase();
    const combined = `${lower} ${respBodyLower}`;

    // Quota / credit exhaustion (Task 9A.5, §6.4)
    if (
      status === 402 ||
      combined.includes('insufficient_quota') ||
      combined.includes('quota_exceeded') ||
      combined.includes('exceeded your current quota') ||
      combined.includes('credit balance is too low') ||
      combined.includes('credits_exhausted') ||
      combined.includes('billing_not_active') ||
      combined.includes('out of credits') ||
      combined.includes('usage limit exceeded') ||
      combined.includes('free tier limit') ||
      combined.includes('insufficient credit')
    ) {
      return {
        category: 'quota_exhausted',
        retryable: false,
        message,
        statusCode: status ?? 429,
      };
    }

    // OAuth / token revocation needing re-authentication (Task 9A.5, §6.4)
    if (
      combined.includes('token_expired') ||
      combined.includes('invalid_grant') ||
      combined.includes('needs_reauth') ||
      combined.includes('re-authenticate')
    ) {
      return {
        category: 'needs_reauth',
        retryable: false,
        message,
        statusCode: status ?? 401,
      };
    }

    if (status === 429) {
      return {
        category: 'rate_limited',
        retryable: true,
        message,
        statusCode: 429,
      };
    }

    if (status === 401 || status === 403) {
      return {
        category: 'auth_failed',
        retryable: false,
        message,
        statusCode: status,
      };
    }

    if (status === 400 || status === 422) {
      return {
        category: 'client_error',
        retryable: false,
        message,
        statusCode: status,
      };
    }

    if (status === 404) {
      return {
        category: 'client_error',
        retryable: false,
        message,
        statusCode: 404,
      };
    }

    if (status && status >= 500) {
      return {
        category: 'server_error',
        retryable: true,
        message,
        statusCode: status,
      };
    }

    const errName = errorObj.name?.toLowerCase() ?? '';
    if (
      lower.includes('abort') ||
      lower.includes('timeout') ||
      errName.includes('abort') ||
      errName.includes('timeout')
    ) {
      return {
        category: 'timeout',
        retryable: true,
        message,
      };
    }

    if (
      lower.includes('other side closed') ||
      lower.includes('econnreset') ||
      lower.includes('und_err_socket') ||
      lower.includes('socket hang up') ||
      lower.includes('premature close') ||
      lower.includes('econnrefused') ||
      lower.includes('network error')
    ) {
      return {
        category: 'server_error',
        retryable: true,
        message,
      };
    }

    return {
      category: 'unknown',
      retryable: false,
      message,
    };
  }
}
