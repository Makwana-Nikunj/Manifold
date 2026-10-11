import http from 'node:http';

export interface FakeBehaviorConfig {
  delayMs?: number;
  statusCode?: number;
  retryAfterSeconds?: number;
  errorOn200?: boolean;
  malformedJson?: boolean;
  preambleOverflow?: boolean;
  slowFirstEventMs?: number;
  midStreamDisconnect?: boolean;
  accountOverrides?: Record<string, FakeBehaviorConfig>;
}

/**
 * Creates and starts a configurable fake upstream server for testing (§3.11).
 */
export function createFakeUpstreamServer(port = 0): Promise<{
  server: http.Server;
  url: string;
  port: number;
  close: () => Promise<void>;
  setConfig: (config: FakeBehaviorConfig) => void;
  resetConfig: () => void;
}> {
  let activeConfig: FakeBehaviorConfig = {};

  const server = http.createServer((req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});
    void handleRequest(req, res).catch(() => {});
  });

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    // Parse behavior overrides from headers or activeConfig
    const behaviorHeader = req.headers['x-fake-behavior'] as string | undefined;
    const config: FakeBehaviorConfig = { ...activeConfig };

    // Apply account-specific overrides if configured
    if (activeConfig.accountOverrides) {
      const authHeader = (req.headers['authorization'] as string | undefined) ?? '';
      const rawKey = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader;
      const override = activeConfig.accountOverrides[rawKey];
      if (override) {
        Object.assign(config, override);
      }
    }

    if (behaviorHeader) {
      const parts = behaviorHeader.split(';');
      for (const part of parts) {
        const [key, val] = part.split(':').map((s) => s.trim());
        if (key === 'delay' && val) config.delayMs = parseInt(val, 10);
        if (key === 'status' && val) config.statusCode = parseInt(val, 10);
        if (key === 'retry-after' && val) config.retryAfterSeconds = parseInt(val, 10);
        if (key === 'error-on-200') config.errorOn200 = true;
        if (key === 'malformed-json') config.malformedJson = true;
        if (key === 'preamble-overflow') config.preambleOverflow = true;
        if (key === 'slow-first-event' && val) config.slowFirstEventMs = parseInt(val, 10);
        if (key === 'mid-stream-disconnect') config.midStreamDisconnect = true;
      }
    }

    if (config.delayMs && config.delayMs > 0) {
      await new Promise((r) => setTimeout(r, config.delayMs));
      if (req.destroyed || res.destroyed || res.writableEnded) {
        return;
      }
    }

    // 1. Injected status code
    if (config.statusCode && config.statusCode !== 200) {
      if (config.retryAfterSeconds) {
        res.setHeader('Retry-After', String(config.retryAfterSeconds));
      }
      res.writeHead(config.statusCode, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            message: `Simulated upstream error status ${config.statusCode}`,
            type: 'upstream_error',
            code: `upstream_${config.statusCode}`,
          },
        }),
      );
      return;
    }

    // 2. Injected malformed JSON
    if (config.malformedJson) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{ "unclosed_json": "data...');
      return;
    }

    // 3. Injected error on 200
    if (config.errorOn200) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            message: 'Upstream returned an error inside an HTTP 200 payload',
            type: 'api_error',
            code: 'service_error',
          },
        }),
      );
      return;
    }

    // Read body
    let rawBody = '';
    try {
      for await (const chunk of req) {
        rawBody += String(chunk);
      }
    } catch {
      return;
    }

    let parsedBody: Record<string, unknown> = {};
    try {
      parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    } catch {
      // ignore
    }

    const isChat = url.pathname.endsWith('/chat/completions');
    const isStream = Boolean(parsedBody['stream']);

    if (isChat) {
      if (!isStream) {
        // Non-streaming completion
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-mock-response-123',
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: (parsedBody['model'] as string) ?? 'mock-model',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: 'Hello from the fake upstream provider!',
                },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 8,
              total_tokens: 18,
            },
          }),
        );
        return;
      }

      // Streaming completion
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      // Preamble overflow test: send 10 non-meaningful data events
      if (config.preambleOverflow) {
        for (let i = 0; i < 10; i++) {
          const emptyChunk = {
            id: 'chatcmpl-overflow',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            choices: [{ index: 0, delta: {}, finish_reason: null }],
          };
          res.write(`data: ${JSON.stringify(emptyChunk)}\n\n`);
        }
        res.end();
        return;
      }

      if (config.slowFirstEventMs && config.slowFirstEventMs > 0) {
        await new Promise((r) => setTimeout(r, config.slowFirstEventMs));
      }

      // Emit first chunk: role
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-stream-1',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
        })}\n\n`,
      );

      // Emit second chunk: meaningful content
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-stream-2',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          choices: [{ index: 0, delta: { content: 'Hello stream' }, finish_reason: null }],
        })}\n\n`,
      );

      if (config.midStreamDisconnect) {
        // Allow the first chunks to reach undici and trigger stream commit point (§6.6)
        await new Promise((r) => setTimeout(r, 100));
        req.socket.destroy();
        return;
      }

      // Emit third chunk: finish_reason
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-stream-3',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })}\n\n`,
      );

      // Emit fourth chunk: usage
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-stream-4',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          choices: [],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        })}\n\n`,
      );

      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    // Default models endpoint
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        object: 'list',
        data: [{ id: 'mock-gpt-4o', object: 'model' }],
      }),
    );
  }

  return new Promise((resolve, reject) => {
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind server address'));
        return;
      }
      const actualPort = addr.port;
      const url = `http://127.0.0.1:${actualPort}/v1`;

      resolve({
        server,
        url,
        port: actualPort,
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res());
          }),
        setConfig: (c) => {
          activeConfig = { ...c };
        },
        resetConfig: () => {
          activeConfig = {};
        },
      });
    });
  });
}
