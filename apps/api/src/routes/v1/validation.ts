import {
  ErrorCode,
  FORWARDED_FIELDS,
  IGNORED_AND_REPORTED_FIELDS,
  MAX_MESSAGES_COUNT,
  MAX_OUTPUT_TOKENS_CAP,
  MAX_TOOLS_COUNT,
  REJECTED_FIELDS,
  type ChatMessage,
  type ChatTool,
} from '@manifold/shared';
import { GatewayError } from '../../middleware/gateway-error.js';

export interface ValidatedChatRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string | string[];
  presence_penalty?: number;
  frequency_penalty?: number;
  seed?: number;
  reasoning_effort?: 'low' | 'medium' | 'high';
  tools?: ChatTool[];
  tool_choice?: unknown;
  parallel_tool_calls?: boolean;
  response_format?: { type: 'text' | 'json_object' | 'json_schema'; [key: string]: unknown };
  n?: number;
  [key: string]: unknown;
}

export interface ValidationOutput {
  request: ValidatedChatRequest;
  ignoredFields: string[];
}

/**
 * Validates chat completion request against the frozen API contract (§6.14).
 * Classifies fields into Forwarded, Ignored-and-reported, and Rejected.
 */
export function validateChatCompletionRequest(raw: unknown): ValidationOutput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new GatewayError({
      code: ErrorCode.INVALID_REQUEST,
      message: 'Request body must be a JSON object',
      status: 400,
    });
  }

  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);

  // 1. Check for rejected fields and unknown fields
  for (const key of keys) {
    if (REJECTED_FIELDS.has(key)) {
      if (key === 'functions' || key === 'function_call') {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: `The '${key}' parameter is deprecated and unsupported. Use 'tools' and 'tool_choice' instead.`,
          param: key,
          status: 400,
        });
      }
      throw new GatewayError({
        code: ErrorCode.UNSUPPORTED_PARAMETER,
        message: `The parameter '${key}' is not supported by this gateway`,
        param: key,
        status: 400,
      });
    }

    if (!FORWARDED_FIELDS.has(key) && !IGNORED_AND_REPORTED_FIELDS.has(key)) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `Unrecognized request field: '${key}'`,
        param: key,
        status: 400,
      });
    }
  }

  // 2. Validate required: model
  const model = record['model'];
  if (!model || typeof model !== 'string' || model.trim() === '') {
    throw new GatewayError({
      code: ErrorCode.INVALID_REQUEST,
      message: "The 'model' parameter is required and must be a non-empty string",
      param: 'model',
      status: 400,
    });
  }

  // 3. Validate required: messages
  const messages = record['messages'];
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new GatewayError({
      code: ErrorCode.INVALID_REQUEST,
      message: "The 'messages' parameter is required and must be a non-empty array",
      param: 'messages',
      status: 400,
    });
  }

  if (messages.length > MAX_MESSAGES_COUNT) {
    throw new GatewayError({
      code: ErrorCode.INVALID_REQUEST,
      message: `The 'messages' array cannot exceed ${MAX_MESSAGES_COUNT} items (received ${messages.length})`,
      param: 'messages',
      status: 400,
    });
  }

  const allowedRoles = new Set(['system', 'developer', 'user', 'assistant', 'tool']);
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i] as Record<string, unknown> | null;
    if (!msg || typeof msg !== 'object') {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `Message at index ${i} must be an object`,
        param: `messages[${i}]`,
        status: 400,
      });
    }
    if (!msg['role'] || typeof msg['role'] !== 'string' || !allowedRoles.has(msg['role'])) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `Message at index ${i} has invalid role: ${String(msg['role'])}`,
        param: `messages[${i}].role`,
        status: 400,
      });
    }
  }

  // 4. Validate max_tokens and max_completion_tokens
  const maxTokens = record['max_tokens'];
  if (maxTokens !== undefined) {
    if (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens < 1) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: "'max_tokens' must be a positive integer",
        param: 'max_tokens',
        status: 400,
      });
    }
    if (maxTokens > MAX_OUTPUT_TOKENS_CAP) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `'max_tokens' cannot exceed ${MAX_OUTPUT_TOKENS_CAP} (received ${maxTokens})`,
        param: 'max_tokens',
        status: 400,
      });
    }
  }

  const maxCompletionTokens = record['max_completion_tokens'];
  if (maxCompletionTokens !== undefined) {
    if (
      typeof maxCompletionTokens !== 'number' ||
      !Number.isInteger(maxCompletionTokens) ||
      maxCompletionTokens < 1
    ) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: "'max_completion_tokens' must be a positive integer",
        param: 'max_completion_tokens',
        status: 400,
      });
    }
    if (maxCompletionTokens > MAX_OUTPUT_TOKENS_CAP) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `'max_completion_tokens' cannot exceed ${MAX_OUTPUT_TOKENS_CAP} (received ${maxCompletionTokens})`,
        param: 'max_completion_tokens',
        status: 400,
      });
    }
  }

  if (
    maxTokens !== undefined &&
    maxCompletionTokens !== undefined &&
    maxTokens !== maxCompletionTokens
  ) {
    throw new GatewayError({
      code: ErrorCode.INVALID_REQUEST,
      message:
        "'max_tokens' and 'max_completion_tokens' cannot both be specified with different values",
      param: 'max_tokens',
      status: 400,
    });
  }

  // 5. Validate n (restricted to 1)
  const n = record['n'];
  if (n !== undefined) {
    if (n !== 1) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `Only n=1 is supported by this gateway (received ${typeof n === 'number' ? n : JSON.stringify(n)})`,
        param: 'n',
        status: 400,
      });
    }
  }

  // 6. Validate temperature & top_p
  const temp = record['temperature'];
  if (temp !== undefined && (typeof temp !== 'number' || temp < 0 || temp > 2)) {
    throw new GatewayError({
      code: ErrorCode.INVALID_REQUEST,
      message: "'temperature' must be a number between 0 and 2",
      param: 'temperature',
      status: 400,
    });
  }

  const topP = record['top_p'];
  if (topP !== undefined && (typeof topP !== 'number' || topP < 0 || topP > 1)) {
    throw new GatewayError({
      code: ErrorCode.INVALID_REQUEST,
      message: "'top_p' must be a number between 0 and 1",
      param: 'top_p',
      status: 400,
    });
  }

  // 7. Validate stream_options
  const streamOptions = record['stream_options'];
  if (streamOptions !== undefined) {
    if (!streamOptions || typeof streamOptions !== 'object' || Array.isArray(streamOptions)) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: "'stream_options' must be an object",
        param: 'stream_options',
        status: 400,
      });
    }
    const optKeys = Object.keys(streamOptions);
    for (const optKey of optKeys) {
      if (optKey !== 'include_usage') {
        throw new GatewayError({
          code: ErrorCode.UNSUPPORTED_PARAMETER,
          message: `The 'stream_options.${optKey}' option is not supported. Only 'include_usage' is supported.`,
          param: `stream_options.${optKey}`,
          status: 400,
        });
      }
    }
  }

  // 8. Validate tools
  const tools = record['tools'];
  if (tools !== undefined) {
    if (!Array.isArray(tools)) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: "'tools' must be an array of function tools",
        param: 'tools',
        status: 400,
      });
    }
    if (tools.length > MAX_TOOLS_COUNT) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `'tools' cannot exceed ${MAX_TOOLS_COUNT} tools (received ${tools.length})`,
        param: 'tools',
        status: 400,
      });
    }
  }

  // 9. Collect ignored fields
  const ignoredFields: string[] = [];
  for (const key of keys) {
    if (IGNORED_AND_REPORTED_FIELDS.has(key)) {
      ignoredFields.push(key);
    }
  }

  // Assemble clean validated forwarded object
  const validated: ValidatedChatRequest = {
    model: model.trim(),
    messages: messages as ChatMessage[],
  };

  for (const key of FORWARDED_FIELDS) {
    if (record[key] !== undefined) {
      validated[key] = record[key];
    }
  }

  return { request: validated, ignoredFields };
}
