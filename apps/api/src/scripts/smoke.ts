/* eslint-disable no-console */
import { request as undiciRequest } from 'undici';

interface SmokeOptions {
  baseUrl: string;
  gatewayKey: string;
}

export async function runSmokeTests(options: SmokeOptions): Promise<boolean> {
  const { baseUrl, gatewayKey } = options;
  const cleanBase = baseUrl.replace(/\/$/, '');
  console.log(`[Smoke] Running against gateway at: ${cleanBase}`);

  // 1. /health/live
  {
    const start = Date.now();
    const res = await undiciRequest(`${cleanBase}/health/live`);
    const elapsed = Date.now() - start;
    if (res.statusCode !== 200) {
      console.error(`✗ /health/live failed with HTTP ${res.statusCode}`);
      return false;
    }
    const body = (await res.body.json()) as { status: string };
    if (body.status !== 'ok') {
      console.error(`✗ /health/live invalid status: ${body.status}`);
      return false;
    }
    console.log(`✓ /health/live passed (${elapsed} ms)`);
  }

  // 2. /health/ready
  {
    const start = Date.now();
    const res = await undiciRequest(`${cleanBase}/health/ready`);
    const elapsed = Date.now() - start;
    if (res.statusCode !== 200) {
      console.error(`✗ /health/ready failed with HTTP ${res.statusCode}`);
      return false;
    }
    const body = (await res.body.json()) as { status: string; snapshot_version?: number };
    if (body.status !== 'ready') {
      console.error(`✗ /health/ready returned status "${body.status}" (expected "ready")`);
      return false;
    }
    console.log(`✓ /health/ready passed (version ${body.snapshot_version ?? 0}, ${elapsed} ms)`);
  }

  // 3. GET /v1/models
  let testModel = 'combo/default';
  {
    const start = Date.now();
    const res = await undiciRequest(`${cleanBase}/v1/models`, {
      headers: {
        Authorization: `Bearer ${gatewayKey}`,
      },
    });
    const elapsed = Date.now() - start;
    if (res.statusCode !== 200) {
      const errBody = await res.body.text();
      console.error(`✗ GET /v1/models failed with HTTP ${res.statusCode}: ${errBody}`);
      return false;
    }
    const body = (await res.body.json()) as { data?: Array<{ id: string }> };
    const models = Array.isArray(body.data) ? body.data : [];
    if (models.length === 0) {
      console.warn(`! GET /v1/models returned 0 models`);
    } else {
      testModel = models[0]?.id ?? 'combo/default';
      console.log(`✓ GET /v1/models passed (${models.length} models, ${elapsed} ms)`);
    }
  }

  // 4. POST /v1/chat/completions (non-streaming)
  {
    const start = Date.now();
    const res = await undiciRequest(`${cleanBase}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${gatewayKey}`,
      },
      body: JSON.stringify({
        model: testModel,
        messages: [{ role: 'user', content: 'Ping' }],
      }),
    });
    const elapsed = Date.now() - start;
    if (res.statusCode !== 200) {
      const errBody = await res.body.text();
      console.error(
        `✗ POST /v1/chat/completions (non-stream) failed with HTTP ${res.statusCode}: ${errBody}`,
      );
      return false;
    }
    const providerHeader = String(res.headers['x-gateway-provider'] ?? 'unknown');
    const modelHeader = String(res.headers['x-gateway-model'] ?? 'unknown');
    const body = (await res.body.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = body.choices?.[0]?.message?.content;
    console.log(
      `✓ POST /v1/chat/completions (non-stream) passed (${providerHeader}/${modelHeader}, ${elapsed} ms): "${content?.slice(0, 40) ?? ''}..."`,
    );
  }

  // 5. POST /v1/chat/completions (streaming)
  {
    const start = Date.now();
    const res = await undiciRequest(`${cleanBase}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${gatewayKey}`,
      },
      body: JSON.stringify({
        model: testModel,
        messages: [{ role: 'user', content: 'Count from 1 to 3' }],
        stream: true,
        stream_options: { include_usage: true },
      }),
    });
    const elapsed = Date.now() - start;
    if (res.statusCode !== 200) {
      const errBody = await res.body.text();
      console.error(
        `✗ POST /v1/chat/completions (stream) failed with HTTP ${res.statusCode}: ${errBody}`,
      );
      return false;
    }

    let chunkCount = 0;
    let receivedDone = false;
    let accumulatedText = '';

    for await (const chunk of res.body) {
      const text = (chunk as Buffer).toString('utf8');
      const lines = text.split('\n');
      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const dataStr = line.slice(6).trim();
          if (dataStr === '[DONE]') {
            receivedDone = true;
          } else {
            try {
              const parsed = JSON.parse(dataStr) as {
                choices?: Array<{ delta?: { content?: string } }>;
              };
              const delta = parsed.choices?.[0]?.delta?.content;
              if (delta) accumulatedText += delta;
              chunkCount++;
            } catch {
              // Ignore non-json lines
            }
          }
        }
      }
    }

    if (!receivedDone) {
      console.error(`✗ Streaming completed without [DONE] sentinel`);
      return false;
    }

    console.log(
      `✓ POST /v1/chat/completions (stream) passed (${chunkCount} chunks, [DONE] received, ${elapsed} ms): "${accumulatedText.slice(0, 40)}..."`,
    );
  }

  console.log(`\n========================================`);
  console.log(`All gateway smoke verification checks PASSED.`);
  console.log(`========================================\n`);
  return true;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const baseUrl = args[0] || process.env['GATEWAY_URL'] || 'http://localhost:3000';
  const gatewayKey = args[1] || process.env['GATEWAY_KEY'] || 'gw_dev_0000000000000000_secret';

  const ok = await runSmokeTests({ baseUrl, gatewayKey });
  if (!ok) {
    process.exit(1);
  }
}

const isDirectRun =
  Boolean(process.argv[1]) && process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/smoke.ts');

if (isDirectRun) {
  main().catch((err: unknown) => {
    console.error('Smoke test failed with unexpected error:', err);
    process.exit(1);
  });
}
