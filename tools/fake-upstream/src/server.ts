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
  // OAuth behavior injection
  oauthDevicePollCount?: number;
  oauthSlowDown?: boolean;
  oauthDeny?: boolean;
  oauthExpire?: boolean;
  oauthInvalidGrant?: boolean;
  oauthTokenError?: boolean;
  oauthSub?: string;
  oauthEmail?: string;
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
  let devicePollCounter = 0;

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
      if (rawBody.trim().startsWith('{')) {
        parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
      } else if (rawBody) {
        const params = new URLSearchParams(rawBody);
        parsedBody = Object.fromEntries(params.entries());
      }
    } catch {
      // ignore
    }

    // -------------------------------------------------------------------------
    // OAuth Endpoints (support both /oauth/* and /v1/oauth/*)
    // -------------------------------------------------------------------------
    const cleanPath = url.pathname.replace(/^\/v1/, '');

    // 1. Authorize (PKCE)
    if (cleanPath === '/oauth/authorize') {
      const state = url.searchParams.get('state') ?? '';
      const redirectUri = url.searchParams.get('redirect_uri') ?? '';
      const simulateError = url.searchParams.get('simulate_error');

      if (simulateError) {
        const dest = new URL(redirectUri);
        dest.searchParams.set('error', simulateError);
        dest.searchParams.set('state', state);
        res.writeHead(302, { Location: dest.toString() });
        res.end();
        return;
      }

      const dest = new URL(redirectUri);
      dest.searchParams.set('code', 'fake_auth_code_' + Math.random().toString(36).substring(2, 10));
      dest.searchParams.set('state', state);
      res.writeHead(302, { Location: dest.toString() });
      res.end();
      return;
    }

    // 2. Token (Exchange authorization_code or refresh_token)
    if (cleanPath === '/oauth/token') {
      if (config.oauthTokenError) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'server_error', error_description: 'Injected token error' }));
        return;
      }

      const grantType = (parsedBody['grant_type'] as string) ?? '';

      if (grantType === 'refresh_token') {
        const refreshToken = parsedBody['refresh_token'] as string;
        if (config.oauthInvalidGrant || refreshToken === 'invalid_grant' || refreshToken?.includes('revoked')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Token revoked or invalid' }));
          return;
        }

        const now = Date.now();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: `fake_access_token_rotated_${now}`,
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: `fake_refresh_token_rotated_${now}`,
            scope: 'api.read',
          }),
        );
        return;
      }

      if (grantType === 'authorization_code') {
        const code = parsedBody['code'] as string;
        if (code === 'invalid_code' || config.oauthDeny) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid authorization code' }));
          return;
        }

        const now = Date.now();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: `fake_access_token_initial_${now}`,
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: `fake_refresh_token_initial_${now}`,
            scope: 'api.read',
          }),
        );
        return;
      }

      if (grantType === 'urn:ietf:params:oauth:grant-type:device_code') {
        devicePollCounter++;

        if (config.oauthDeny) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'access_denied' }));
          return;
        }

        if (config.oauthExpire) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'expired_token' }));
          return;
        }

        const threshold = config.oauthDevicePollCount ?? 2;
        if (devicePollCounter < threshold) {
          if (config.oauthSlowDown) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'slow_down' }));
            return;
          }
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'authorization_pending' }));
          return;
        }

        const now = Date.now();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: `fake_device_access_token_${now}`,
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: `fake_device_refresh_token_${now}`,
            scope: 'api.read',
          }),
        );
        return;
      }

      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unsupported_grant_type' }));
      return;
    }

    // 3. Device Start
    if (cleanPath === '/oauth/device') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          device_code: 'fake_device_code_' + Math.random().toString(36).substring(2, 10),
          user_code: 'ABCD-EFGH',
          verification_uri: `http://${req.headers.host ?? 'localhost'}/device`,
          expires_in: 600,
          interval: 1,
        }),
      );
      return;
    }

    // 4. Device Token Poll
    if (cleanPath === '/oauth/device/token') {
      devicePollCounter++;

      if (config.oauthDeny) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'access_denied' }));
        return;
      }

      if (config.oauthExpire) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'expired_token' }));
        return;
      }

      const threshold = config.oauthDevicePollCount ?? 2;
      if (devicePollCounter < threshold) {
        if (config.oauthSlowDown) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'slow_down' }));
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'authorization_pending' }));
        return;
      }

      const now = Date.now();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: `fake_device_access_token_${now}`,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: `fake_device_refresh_token_${now}`,
          scope: 'api.read',
        }),
      );
      return;
    }

    // 4b. Kilo Code Device Start
    if (cleanPath === '/api/device-auth/codes' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 'kilo_code_' + Math.random().toString(36).substring(2, 10),
          user_code: 'KILO-' + Math.random().toString(36).substring(2, 6).toUpperCase(),
          verification_url: 'http://localhost:4000/device',
          verificationUrl: 'http://localhost:4000/device',
          expiresIn: 600,
          interval: 1,
        }),
      );
      return;
    }

    // 4c. Kilo Code Device Poll
    if (cleanPath.startsWith('/api/device-auth/codes/') && req.method === 'GET') {
      devicePollCounter++;
      if (config.oauthDeny) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'access_denied' }));
        return;
      }
      if (config.oauthExpire) {
        res.writeHead(410, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'expired_token' }));
        return;
      }

      const threshold = config.oauthDevicePollCount ?? 2;
      if (devicePollCounter < threshold) {
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'pending' }));
        return;
      }

      const now = Date.now();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          token: `kilo_jwt_token_${now}`,
          expiresIn: 3600,
          user: {
            id: 'kilo_user_123',
            email: 'dev@kilo.ai',
          },
        }),
      );
      return;
    }

    // 5. Revoke
    if (cleanPath === '/oauth/revoke') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'revoked' }));
      return;
    }

    // 6. Userinfo / Identity
    if (cleanPath === '/oauth/userinfo') {
      const authHeader = req.headers['authorization'] ?? '';
      if (!authHeader.startsWith('Bearer ')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          sub: config.oauthSub ?? 'fake_oauth_user_1',
          email: config.oauthEmail ?? 'user@example.com',
          name: 'Fake OAuth User',
        }),
      );
      return;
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
          devicePollCounter = 0;
        },
      });
    });
  });
}
