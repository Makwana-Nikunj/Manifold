/**
 * Context estimate utility — body bytes to estimated input tokens with configurable chars_per_token.
 * Spec §6.3 & Task 10.5:
 * Conservative upper-bound estimate labeled as an estimate.
 * Routing hint, not a measurement. Default chars_per_token = 3.
 */

export interface ContextEstimateOptions {
  charsPerToken?: number;
}

export function estimateInputTokens(body: unknown, options?: ContextEstimateOptions): number {
  const charsPerToken = Math.max(1, options?.charsPerToken ?? 3);

  if (!body || typeof body !== 'object' || Object.keys(body).length === 0) {
    return 0;
  }

  // If messages array exists, count characters in message contents
  const messages = (body as { messages?: unknown[] }).messages;
  if (Array.isArray(messages)) {
    let totalChars = 0;
    for (const msg of messages) {
      if (!msg || typeof msg !== 'object') continue;
      const content = (msg as { content?: unknown }).content;
      if (typeof content === 'string') {
        totalChars += content.length;
      } else if (Array.isArray(content)) {
        for (const part of content) {
          if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
            totalChars += (part as { text: string }).text.length;
          }
        }
      }
    }
    // Add structural framing overhead (approx 4 chars per message)
    totalChars += messages.length * 4;
    return Math.ceil(totalChars / charsPerToken);
  }

  // Fallback: estimate based on serialized body length
  try {
    const serialized = JSON.stringify(body);
    return Math.ceil(serialized.length / charsPerToken);
  } catch {
    return 0;
  }
}
