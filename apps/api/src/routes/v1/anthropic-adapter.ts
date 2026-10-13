import crypto from 'node:crypto';
import { z } from 'zod';
import type { ValidatedChatRequest } from './validation.js';
import { GatewayError } from '../../middleware/gateway-error.js';
import { ErrorCode, type ChatMessage } from '@manifold/shared';

// =============================================================================
// Anthropic Request Schemas
// =============================================================================

const AnthropicTextContentSchema = z.object({
  type: z.literal('text'),
  text: z.string(),
});

const AnthropicImageContentSchema = z.object({
  type: z.literal('image'),
  source: z.object({
    type: z.literal('base64'),
    media_type: z.string(),
    data: z.string(),
  }),
});

const AnthropicToolUseContentSchema = z.object({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: z.record(z.unknown()),
});

const AnthropicToolResultContentSchema = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  content: z.unknown().optional(),
  is_error: z.boolean().optional(),
}).passthrough();

const AnthropicThinkingContentSchema = z.object({
  type: z.literal('thinking'),
  thinking: z.string().optional(),
  signature: z.string().optional(),
}).passthrough();

const AnthropicRedactedThinkingContentSchema = z.object({
  type: z.literal('redacted_thinking'),
  data: z.string().optional(),
}).passthrough();

const AnthropicContentBlockSchema = z.union([
  AnthropicTextContentSchema,
  AnthropicImageContentSchema,
  AnthropicToolUseContentSchema,
  AnthropicToolResultContentSchema,
  AnthropicThinkingContentSchema,
  AnthropicRedactedThinkingContentSchema,
  z.object({ type: z.string() }).passthrough(),
]);

const AnthropicMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system', 'developer']),
  content: z.union([z.string(), z.array(AnthropicContentBlockSchema)]),
}).passthrough();

const AnthropicToolSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  input_schema: z.record(z.unknown()).default({}),
}).passthrough();

export const AnthropicMessagesRequestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(AnthropicMessageSchema).min(1),
  max_tokens: z.number().int().positive().default(4096),
  system: z.union([z.string(), z.array(z.unknown())]).optional(),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  stream: z.boolean().optional().default(false),
  tools: z.array(AnthropicToolSchema).optional(),
  tool_choice: z.unknown().optional(),
  stop_sequences: z.array(z.string()).optional(),
  metadata: z.record(z.unknown()).optional(),
}).passthrough();

export type AnthropicMessagesRequest = z.infer<typeof AnthropicMessagesRequestSchema>;

// =============================================================================
// Request Translator: Anthropic Messages -> OpenAI Chat Completions
// =============================================================================

/**
 * Translates an Anthropic Messages request into Manifold's internal ValidatedChatRequest.
 */
export function translateAnthropicToOpenAI(rawBody: unknown): {
  request: ValidatedChatRequest;
  originalModel: string;
} {
  const parseResult = AnthropicMessagesRequestSchema.safeParse(rawBody);
  if (!parseResult.success) {
    const firstIssue = parseResult.error.issues[0];
    const message = firstIssue
      ? `${firstIssue.path.join('.')}: ${firstIssue.message}`
      : 'Invalid Anthropic Messages request';
    throw new GatewayError({
      code: ErrorCode.INVALID_REQUEST,
      message,
      status: 400,
    });
  }

  const anthropicReq = parseResult.data;
  const originalModel = anthropicReq.model;
  const openAiMessages: ChatMessage[] = [];

  // 1. Process system prompt
  if (anthropicReq.system) {
    let systemText = '';
    if (typeof anthropicReq.system === 'string') {
      systemText = anthropicReq.system;
    } else if (Array.isArray(anthropicReq.system)) {
      systemText = anthropicReq.system
        .map((block) => {
          if (typeof block === 'string') return block;
          if (block && typeof block === 'object' && 'text' in block) {
            return String((block as { text: unknown }).text ?? '');
          }
          return '';
        })
        .filter(Boolean)
        .join('\n\n');
    }
    if (systemText.trim()) {
      openAiMessages.push({
        role: 'system',
        content: systemText,
      });
    }
  }

  // 2. Process conversation messages
  for (const msg of anthropicReq.messages) {
    if (msg.role === 'system' || msg.role === 'developer') {
      let sysContent = '';
      if (typeof msg.content === 'string') {
        sysContent = msg.content;
      } else if (Array.isArray(msg.content)) {
        sysContent = msg.content
          .map((b) => {
            if (typeof b === 'string') return b;
            if (b && typeof b === 'object' && 'text' in b) {
              return String((b as { text: unknown }).text ?? '');
            }
            return '';
          })
          .filter(Boolean)
          .join('\n\n');
      }
      if (sysContent.trim()) {
        openAiMessages.push({
          role: 'system',
          content: sysContent,
        });
      }
      continue;
    }

    if (typeof msg.content === 'string') {
      openAiMessages.push({
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: msg.content,
      });
      continue;
    }

    if (Array.isArray(msg.content)) {
      if (msg.role === 'assistant') {
        const textParts: string[] = [];
        const toolCalls: Array<{
          id: string;
          type: 'function';
          function: { name: string; arguments: string };
        }> = [];

        for (const block of msg.content) {
          if (block.type === 'text' && 'text' in block) {
            textParts.push(String((block as { text: unknown }).text));
          } else if (block.type === 'tool_use' && 'name' in block) {
            const tu = block as { id: string; name: string; input?: Record<string, unknown> };
            toolCalls.push({
              id: tu.id,
              type: 'function',
              function: {
                name: tu.name,
                arguments: JSON.stringify(tu.input ?? {}),
              },
            });
          }
        }

        const assistantMsg: Record<string, unknown> = {
          role: 'assistant',
          content: textParts.length > 0 ? textParts.join('\n') : null,
        };
        if (toolCalls.length > 0) {
          assistantMsg['tool_calls'] = toolCalls;
        }

        openAiMessages.push(assistantMsg as unknown as ChatMessage);
      } else {
        // user or any other role
        const textParts: string[] = [];
        const contentArray: Array<Record<string, unknown>> = [];
        let hasImage = false;

        for (const block of msg.content) {
          if (block.type === 'tool_result') {
            const tr = block as {
              tool_use_id?: string;
              content?: unknown;
              is_error?: boolean;
            };
            let resultText = '';
            if (typeof tr.content === 'string') {
              resultText = tr.content;
            } else if (Array.isArray(tr.content)) {
              resultText = tr.content
                .map((c) => {
                  if (typeof c === 'string') return c;
                  if (c && typeof c === 'object' && 'text' in c) {
                    return String((c as { text: unknown }).text ?? '');
                  }
                  return JSON.stringify(c);
                })
                .join('\n');
            } else if (tr.content !== undefined && tr.content !== null) {
              resultText = JSON.stringify(tr.content);
            }
            openAiMessages.push({
              role: 'tool',
              tool_call_id: tr.tool_use_id ?? '',
              content: resultText,
            } as unknown as ChatMessage);
          } else if (block.type === 'text' && 'text' in block) {
            const textVal = String((block as { text: unknown }).text);
            textParts.push(textVal);
            contentArray.push({ type: 'text', text: textVal });
          } else if (block.type === 'image' && 'source' in block) {
            const imgBlock = block as {
              source: { media_type: string; data: string };
            };
            hasImage = true;
            contentArray.push({
              type: 'image_url',
              image_url: {
                url: `data:${imgBlock.source.media_type};base64,${imgBlock.source.data}`,
              },
            });
          }
        }

        if (hasImage) {
          openAiMessages.push({
            role: 'user',
            content: contentArray as unknown as string,
          });
        } else if (textParts.length > 0) {
          openAiMessages.push({
            role: 'user',
            content: textParts.join('\n'),
          });
        }
      }
    }
  }

  // 3. Process tools
  let openAiTools: Array<{
    type: 'function';
    function: { name: string; description?: string; parameters: Record<string, unknown> };
  }> | undefined;

  if (anthropicReq.tools && anthropicReq.tools.length > 0) {
    openAiTools = anthropicReq.tools.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        ...(t.description ? { description: t.description } : {}),
        parameters: t.input_schema,
      },
    }));
  }

  const openAiRequest: ValidatedChatRequest = {
    model: originalModel,
    messages: openAiMessages,
    stream: anthropicReq.stream ?? false,
    max_tokens: anthropicReq.max_tokens,
    max_completion_tokens: anthropicReq.max_tokens,
    ...(anthropicReq.temperature !== undefined ? { temperature: anthropicReq.temperature } : {}),
    ...(anthropicReq.top_p !== undefined ? { top_p: anthropicReq.top_p } : {}),
    ...(anthropicReq.stop_sequences ? { stop: anthropicReq.stop_sequences } : {}),
    ...(openAiTools ? { tools: openAiTools } : {}),
  };

  return {
    request: openAiRequest,
    originalModel,
  };
}

// =============================================================================
// Response Translator: OpenAI Chat Completions -> Anthropic Messages
// =============================================================================

function mapFinishReasonToStopReason(
  finishReason?: string | null,
): 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use' {
  switch (finishReason) {
    case 'stop':
      return 'end_turn';
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'content_filter':
      return 'stop_sequence';
    default:
      return 'end_turn';
  }
}

/**
 * Translates a non-streaming OpenAI Chat Completion response to an Anthropic Message payload.
 */
export function translateOpenAIToAnthropicResponse(
  openAiResp: Record<string, unknown>,
  originalModel: string,
): Record<string, unknown> {
  const choices = (openAiResp['choices'] as Array<Record<string, unknown>>) ?? [];
  const firstChoice = choices[0] ?? {};
  const message = (firstChoice['message'] as Record<string, unknown>) ?? {};
  const finishReason = firstChoice['finish_reason'] as string | null | undefined;
  const usage = (openAiResp['usage'] as Record<string, unknown>) ?? {};

  const content: Array<Record<string, unknown>> = [];

  // Text content
  if (typeof message['content'] === 'string' && message['content'].length > 0) {
    content.push({
      type: 'text',
      text: message['content'],
    });
  }

  // Tool calls
  if (Array.isArray(message['tool_calls'])) {
    for (const call of message['tool_calls'] as Array<Record<string, unknown>>) {
      const fn = (call['function'] as Record<string, unknown>) ?? {};
      let inputObj: Record<string, unknown> = {};
      try {
        inputObj = JSON.parse((fn['arguments'] as string) || '{}');
      } catch {
        inputObj = { raw: fn['arguments'] };
      }

      content.push({
        type: 'tool_use',
        id: (call['id'] as string) || `tool_${crypto.randomUUID()}`,
        name: (fn['name'] as string) || '',
        input: inputObj,
      });
    }
  }

  const rawId = (openAiResp['id'] as string) || crypto.randomUUID();
  const msgId = rawId.startsWith('msg_') ? rawId : `msg_${rawId.replace(/^chatcmpl-/, '')}`;

  return {
    id: msgId,
    type: 'message',
    role: 'assistant',
    model: originalModel,
    content,
    stop_reason: mapFinishReasonToStopReason(finishReason),
    stop_sequence: null,
    usage: {
      input_tokens: (usage['prompt_tokens'] as number) ?? 0,
      output_tokens: (usage['completion_tokens'] as number) ?? 0,
    },
  };
}

// =============================================================================
// Streaming SSE Transformer: OpenAI SSE -> Anthropic SSE
// =============================================================================

export class AnthropicSseTransformer {
  private originalModel: string;
  private messageStarted = false;
  private messageId: string | null = null;
  private blockIndex = 0;
  private inTextBlock = false;
  private inToolBlock = false;
  private currentToolId: string | null = null;
  private currentToolName: string | null = null;
  private outputTokens = 0;
  private stopReason: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use' = 'end_turn';
  private buffer = '';

  constructor(originalModel: string) {
    this.originalModel = originalModel;
  }

  /**
   * Accepts a raw incoming text buffer from upstream OpenAI SSE,
   * extracts lines, and returns formatted Anthropic SSE event strings.
   */
  public transform(chunk: string): string[] {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? ''; // keep remainder

    const events: string[] = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':')) continue; // comments or blank
      if (trimmed === 'data: [DONE]') {
        // Stream completed
        continue;
      }

      if (trimmed.startsWith('data: ')) {
        const jsonStr = trimmed.slice(6);
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(jsonStr);
        } catch {
          continue;
        }

        const eventsFromChunk = this.processOpenAiChunk(parsed);
        events.push(...eventsFromChunk);
      }
    }

    return events;
  }

  /**
   * Called when stream ends to emit final closing events.
   */
  public finish(): string[] {
    const events: string[] = [];

    if (!this.messageStarted) {
      // Degraded empty stream fallback
      events.push(
        this.formatSseEvent('message_start', {
          type: 'message_start',
          message: {
            id: `msg_${crypto.randomUUID()}`,
            type: 'message',
            role: 'assistant',
            model: this.originalModel,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        }),
      );
    }

    if (this.inTextBlock || this.inToolBlock) {
      events.push(
        this.formatSseEvent('content_block_stop', {
          type: 'content_block_stop',
          index: this.blockIndex,
        }),
      );
      this.inTextBlock = false;
      this.inToolBlock = false;
    }

    events.push(
      this.formatSseEvent('message_delta', {
        type: 'message_delta',
        delta: {
          stop_reason: this.stopReason,
          stop_sequence: null,
        },
        usage: {
          output_tokens: Math.max(1, this.outputTokens),
        },
      }),
    );

    events.push(
      this.formatSseEvent('message_stop', {
        type: 'message_stop',
      }),
    );

    return events;
  }

  private processOpenAiChunk(chunk: Record<string, unknown>): string[] {
    const events: string[] = [];

    // 1. Emit message_start on the very first meaningful event
    if (!this.messageStarted) {
      this.messageStarted = true;
      const rawId = (chunk['id'] as string) || crypto.randomUUID();
      this.messageId = rawId.startsWith('msg_') ? rawId : `msg_${rawId.replace(/^chatcmpl-/, '')}`;

      const usage = chunk['usage'] as Record<string, unknown> | undefined;
      const promptTokens = (usage?.['prompt_tokens'] as number) ?? 0;

      events.push(
        this.formatSseEvent('message_start', {
          type: 'message_start',
          message: {
            id: this.messageId,
            type: 'message',
            role: 'assistant',
            model: this.originalModel,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: {
              input_tokens: promptTokens,
              output_tokens: 1,
            },
          },
        }),
      );
    }

    const choices = (chunk['choices'] as Array<Record<string, unknown>>) ?? [];
    if (choices.length === 0) return events;

    const firstChoice = choices[0] ?? {};
    const delta = (firstChoice['delta'] as Record<string, unknown>) ?? {};
    const finishReason = firstChoice['finish_reason'] as string | null | undefined;

    // 2. Handle Text Content
    const textContent = (delta['content'] as string | undefined) ?? (delta['reasoning_content'] as string | undefined);
    if (typeof textContent === 'string' && textContent.length > 0) {
      if (!this.inTextBlock) {
        if (this.inToolBlock) {
          events.push(
            this.formatSseEvent('content_block_stop', {
              type: 'content_block_stop',
              index: this.blockIndex++,
            }),
          );
          this.inToolBlock = false;
        }
        this.inTextBlock = true;
        events.push(
          this.formatSseEvent('content_block_start', {
            type: 'content_block_start',
            index: this.blockIndex,
            content_block: {
              type: 'text',
              text: '',
            },
          }),
        );
      }

      this.outputTokens += Math.max(1, Math.ceil(textContent.length / 4));
      events.push(
        this.formatSseEvent('content_block_delta', {
          type: 'content_block_delta',
          index: this.blockIndex,
          delta: {
            type: 'text_delta',
            text: textContent,
          },
        }),
      );
    }

    // 3. Handle Tool Calls
    if (Array.isArray(delta['tool_calls'])) {
      for (const call of delta['tool_calls'] as Array<Record<string, unknown>>) {
        const fn = (call['function'] as Record<string, unknown>) ?? {};
        const callId = call['id'] as string | undefined;
        const fnName = fn['name'] as string | undefined;
        const fnArgs = fn['arguments'] as string | undefined;

        if (callId || fnName) {
          if (this.inTextBlock || this.inToolBlock) {
            events.push(
              this.formatSseEvent('content_block_stop', {
                type: 'content_block_stop',
                index: this.blockIndex++,
              }),
            );
            this.inTextBlock = false;
            this.inToolBlock = false;
          }

          this.inToolBlock = true;
          this.currentToolId = callId || `tool_${crypto.randomUUID()}`;
          this.currentToolName = fnName || '';

          events.push(
            this.formatSseEvent('content_block_start', {
              type: 'content_block_start',
              index: this.blockIndex,
              content_block: {
                type: 'tool_use',
                id: this.currentToolId,
                name: this.currentToolName,
                input: {},
              },
            }),
          );
        }

        if (fnArgs && this.inToolBlock) {
          events.push(
            this.formatSseEvent('content_block_delta', {
              type: 'content_block_delta',
              index: this.blockIndex,
              delta: {
                type: 'input_json_delta',
                partial_json: fnArgs,
              },
            }),
          );
        }
      }
    }

    // 4. Handle Finish Reason
    if (finishReason) {
      this.stopReason = mapFinishReasonToStopReason(finishReason);
      if (this.inTextBlock || this.inToolBlock) {
        events.push(
          this.formatSseEvent('content_block_stop', {
            type: 'content_block_stop',
            index: this.blockIndex++,
          }),
        );
        this.inTextBlock = false;
        this.inToolBlock = false;
      }
    }

    // If usage provided in final chunk
    const chunkUsage = chunk['usage'] as Record<string, unknown> | undefined;
    if (chunkUsage && typeof chunkUsage['completion_tokens'] === 'number') {
      this.outputTokens = chunkUsage['completion_tokens'];
    }

    return events;
  }

  private formatSseEvent(eventType: string, data: Record<string, unknown>): string {
    return `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
  }
}

// =============================================================================
// Error Formatter: Anthropic Error Envelope
// =============================================================================

export function formatAnthropicError(err: unknown): {
  statusCode: number;
  payload: Record<string, unknown>;
} {
  let statusCode = 500;
  let errorType = 'api_error';
  let message = 'An unexpected error occurred';

  if (err instanceof GatewayError) {
    statusCode = err.status;
    message = err.message;

    switch (err.status) {
      case 400:
        errorType = 'invalid_request_error';
        break;
      case 401:
        errorType = 'authentication_error';
        break;
      case 403:
        errorType = 'permission_error';
        break;
      case 404:
        errorType = 'not_found_error';
        break;
      case 429:
        errorType = 'rate_limit_error';
        break;
      case 502:
      case 503:
      case 504:
        errorType = 'overloaded_error';
        break;
      default:
        errorType = 'api_error';
    }
  } else if (err instanceof Error) {
    message = err.message;
  }

  return {
    statusCode,
    payload: {
      type: 'error',
      error: {
        type: errorType,
        message,
      },
    },
  };
}
