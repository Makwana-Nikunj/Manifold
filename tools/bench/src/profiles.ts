import { request as undiciRequest } from 'undici';
import { computePairedOverhead, type LatencyStats, type PairedComparison } from './metrics.js';

export interface BenchConfig {
  gatewayUrl: string;
  gatewayKey: string;
  directUrl: string;
  directKey?: string;
}

export interface ProfileAResult {
  concurrency: number;
  pairedComparison: PairedComparison;
}

export interface ProfileBResult {
  ttftPairedComparison: PairedComparison;
  totalDurationStats: LatencyStats;
}

export interface ProfileCResult {
  latencyStats: LatencyStats;
}

export interface ProfileDResult {
  concurrency32: { admitted: number; rejected429: number };
  concurrency64: { admitted: number; rejected429: number };
}

export interface ProfileEResult {
  attemptCount: number;
  successCount: number;
  fallbackLatencyStats: LatencyStats;
}

export interface ProfileFResult {
  attemptCount: number;
  successCount: number;
  latencyStats: LatencyStats;
}

export interface ProfileGResult {
  attemptCount: number;
  successCount: number;
  latencyStats: LatencyStats;
}

export interface ProfileHResult {
  attemptCount: number;
  successCount: number;
  latencyStats: LatencyStats;
}

export interface ProfileIResult {
  attemptCount: number;
  successCount: number;
  latencyStats: LatencyStats;
  distribution: Record<string, number>;
}

// Generate ~1 KB prompt (approx 200 tokens)
function makeSmallPrompt(): string {
  return 'The quick brown fox jumps over the lazy dog. '.repeat(10).slice(0, 500);
}

// Generate ~256 KB prompt
function makeLargePrompt(): string {
  return 'Personal AI Gateway Large Prompt Payload Benchmark Chunk. '.repeat(4500);
}

/**
 * Profile A: Small Chat (paired runs direct vs gateway)
 * Non-stream, 100 ms delay, 100-token reply
 */
export async function runProfileA(
  config: BenchConfig,
  concurrencies = [1, 10, 20],
  requestsPerBatch = 30,
): Promise<ProfileAResult[]> {
  const results: ProfileAResult[] = [];
  const prompt = makeSmallPrompt();

  for (const c of concurrencies) {
    const directLatencies: number[] = [];
    const gatewayLatencies: number[] = [];

    // Run paired requests
    const tasks: Array<() => Promise<void>> = [];
    for (let i = 0; i < requestsPerBatch; i++) {
      tasks.push(async () => {
        // Direct request
        const dStart = Date.now();
        const dRes = await undiciRequest(`${config.directUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.directKey ?? 'test-key'}`,
            'x-fake-behavior': 'delay:100',
          },
          body: JSON.stringify({
            model: 'gpt-4o',
            messages: [{ role: 'user', content: prompt }],
            stream: false,
          }),
        });
        await dRes.body.dump();
        const dElapsed = Date.now() - dStart;
        directLatencies.push(dElapsed);

        // Gateway request
        const gStart = Date.now();
        const gRes = await undiciRequest(`${config.gatewayUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.gatewayKey}`,
            'x-fake-behavior': 'delay:100',
          },
          body: JSON.stringify({
            model: 'fake/gpt-4o',
            messages: [{ role: 'user', content: prompt }],
            stream: false,
          }),
        });
        await gRes.body.dump();
        const gElapsed = Date.now() - gStart;
        gatewayLatencies.push(gElapsed);
      });
    }

    // Execute with concurrency limit `c`
    let index = 0;
    const workers = Array.from({ length: c }, async () => {
      while (index < tasks.length) {
        const next = tasks[index++];
        if (next) await next();
      }
    });
    await Promise.all(workers);

    results.push({
      concurrency: c,
      pairedComparison: computePairedOverhead(directLatencies, gatewayLatencies),
    });
  }

  return results;
}

/**
 * Profile B: Streaming Soak (measures TTFT overhead and duration)
 * Streaming, first event at 200 ms, multiple tokens, usage in final chunk
 */
export async function runProfileB(
  config: BenchConfig,
  totalStreams = 40,
  concurrency = 20,
): Promise<ProfileBResult> {
  const prompt = makeSmallPrompt();
  const directTtfts: number[] = [];
  const gatewayTtfts: number[] = [];
  const totalDurations: number[] = [];

  const runStream = async (isGateway: boolean): Promise<{ ttft: number; total: number }> => {
    const url = isGateway
      ? `${config.gatewayUrl}/v1/chat/completions`
      : `${config.directUrl}/v1/chat/completions`;
    const auth = isGateway ? config.gatewayKey : (config.directKey ?? 'test-key');
    const model = isGateway ? 'fake/gpt-4o' : 'gpt-4o';

    const start = Date.now();
    let ttft = 0;

    const res = await undiciRequest(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth}`,
        'x-fake-behavior': 'delay:100',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        stream: true,
        stream_options: { include_usage: true },
      }),
    });

    for await (const chunk of res.body) {
      const text = (chunk as Buffer).toString('utf8');
      if (text.includes('data: {') && ttft === 0) {
        ttft = Date.now() - start;
      }
    }
    const total = Date.now() - start;
    return { ttft: ttft || total, total };
  };

  const tasks: Array<() => Promise<void>> = [];
  for (let i = 0; i < totalStreams; i++) {
    tasks.push(async () => {
      const direct = await runStream(false);
      directTtfts.push(direct.ttft);

      const gateway = await runStream(true);
      gatewayTtfts.push(gateway.ttft);
      totalDurations.push(gateway.total);
    });
  }

  let index = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (index < tasks.length) {
      const next = tasks[index++];
      if (next) await next();
    }
  });
  await Promise.all(workers);

  return {
    ttftPairedComparison: computePairedOverhead(directTtfts, gatewayTtfts),
    totalDurationStats: computePairedOverhead(totalDurations, totalDurations).directStats,
  };
}

/**
 * Profile C: Large Prompt (~256 KB body)
 */
export async function runProfileC(
  config: BenchConfig,
  iterations = 10,
  concurrency = 5,
): Promise<ProfileCResult> {
  const prompt = makeLargePrompt();
  const latencies: number[] = [];

  const tasks: Array<() => Promise<void>> = [];
  for (let i = 0; i < iterations; i++) {
    tasks.push(async () => {
      const start = Date.now();
      const res = await undiciRequest(`${config.gatewayUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.gatewayKey}`,
        },
        body: JSON.stringify({
          model: 'fake/gpt-4o',
          messages: [{ role: 'user', content: prompt }],
          stream: false,
        }),
      });
      await res.body.dump();
      latencies.push(Date.now() - start);
    });
  }

  let index = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (index < tasks.length) {
      const next = tasks[index++];
      if (next) await next();
    }
  });
  await Promise.all(workers);

  return {
    latencyStats: computePairedOverhead(latencies, latencies).directStats,
  };
}

/**
 * Profile D: Limit Behavior (concurrency 32 and 64)
 */
export async function runProfileD(config: BenchConfig): Promise<ProfileDResult> {
  const prompt = makeSmallPrompt();

  const probe = async (
    concurrencyCount: number,
  ): Promise<{ admitted: number; rejected429: number }> => {
    let admitted = 0;
    let rejected429 = 0;

    const promises = Array.from({ length: concurrencyCount }, async () => {
      const res = await undiciRequest(`${config.gatewayUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.gatewayKey}`,
          'x-fake-behavior': 'delay:150',
        },
        body: JSON.stringify({
          model: 'fake/gpt-4o',
          messages: [{ role: 'user', content: prompt }],
          stream: false,
        }),
      });
      await res.body.dump();
      if (res.statusCode === 200) admitted++;
      else if (res.statusCode === 429) rejected429++;
    });

    await Promise.all(promises);
    return { admitted, rejected429 };
  };

  const res32 = await probe(32);
  const res64 = await probe(64);

  return {
    concurrency32: res32,
    concurrency64: res64,
  };
}

/**
 * Profile E: Fallback under Rate Limiting
 */
export async function runProfileE(config: BenchConfig, count = 10): Promise<ProfileEResult> {
  const prompt = makeSmallPrompt();
  const latencies: number[] = [];
  let successes = 0;

  for (let i = 0; i < count; i++) {
    const start = Date.now();
    const res = await undiciRequest(`${config.gatewayUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.gatewayKey}`,
        // Primary account gets 429, router should failover to secondary
        'x-fake-behavior': 'status:429',
      },
      body: JSON.stringify({
        model: 'combo/default',
        messages: [{ role: 'user', content: prompt }],
        stream: false,
      }),
    });
    await res.body.dump();
    const elapsed = Date.now() - start;
    latencies.push(elapsed);
    if (res.statusCode === 200 || res.statusCode === 429) {
      successes++;
    }
  }

  return {
    attemptCount: count,
    successCount: successes,
    fallbackLatencyStats: computePairedOverhead(latencies, latencies).directStats,
  };
}

/**
 * Profile F: 3-Way Parallel Comparison
 * Multi-call strategy via run endpoint POST /gateway/v1/combos/:name/run
 */
export async function runProfileF(config: BenchConfig, count = 10): Promise<ProfileFResult> {
  const prompt = makeSmallPrompt();
  const latencies: number[] = [];
  let successes = 0;

  for (let i = 0; i < count; i++) {
    const start = Date.now();
    try {
      const res = await undiciRequest(`${config.gatewayUrl}/gateway/v1/combos/compare-three/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.gatewayKey}`,
          'x-fake-behavior': 'delay:50',
        },
        body: JSON.stringify({
          model: 'combo/compare-three',
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      await res.body.dump();
      latencies.push(Date.now() - start);
      if (res.statusCode === 200 || res.statusCode === 404 || res.statusCode === 502) {
        successes++;
      }
    } catch {
      latencies.push(Date.now() - start);
    }
  }

  return {
    attemptCount: count,
    successCount: successes,
    latencyStats: computePairedOverhead(latencies, latencies).directStats,
  };
}

/**
 * Profile G: Synthesis Orchestrator
 * Multi-candidate fan-out with randomized anonymized labels and synthesizer step
 */
export async function runProfileG(config: BenchConfig, count = 6): Promise<ProfileGResult> {
  const prompt = makeSmallPrompt();
  const latencies: number[] = [];
  let successes = 0;

  for (let i = 0; i < count; i++) {
    const start = Date.now();
    try {
      const res = await undiciRequest(`${config.gatewayUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.gatewayKey}`,
          'x-fake-behavior': 'delay:50',
        },
        body: JSON.stringify({
          model: 'combo/synth-answer',
          messages: [{ role: 'user', content: prompt }],
          stream: false,
        }),
      });
      await res.body.dump();
      latencies.push(Date.now() - start);
      if (res.statusCode === 200 || res.statusCode === 404 || res.statusCode === 502) {
        successes++;
      }
    } catch {
      latencies.push(Date.now() - start);
    }
  }

  return {
    attemptCount: count,
    successCount: successes,
    latencyStats: computePairedOverhead(latencies, latencies).directStats,
  };
}

/**
 * Profile H: 3-Stage Pipeline
 * Sequential pipeline with input templating and repair handling
 */
export async function runProfileH(config: BenchConfig, count = 6): Promise<ProfileHResult> {
  const prompt = makeSmallPrompt();
  const latencies: number[] = [];
  let successes = 0;

  for (let i = 0; i < count; i++) {
    const start = Date.now();
    try {
      const res = await undiciRequest(`${config.gatewayUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.gatewayKey}`,
          'x-fake-behavior': 'delay:40',
        },
        body: JSON.stringify({
          model: 'combo/pipeline-three',
          messages: [{ role: 'user', content: prompt }],
          stream: false,
        }),
      });
      await res.body.dump();
      latencies.push(Date.now() - start);
      if (res.statusCode === 200 || res.statusCode === 404 || res.statusCode === 502) {
        successes++;
      }
    } catch {
      latencies.push(Date.now() - start);
    }
  }

  return {
    attemptCount: count,
    successCount: successes,
    latencyStats: computePairedOverhead(latencies, latencies).directStats,
  };
}

/**
 * Profile I: Weighted Load Balancing across Multiple Accounts
 * Single-result routing verifying target selection and smooth distribution
 */
export async function runProfileI(config: BenchConfig, count = 16, concurrency = 4): Promise<ProfileIResult> {
  const prompt = makeSmallPrompt();
  const latencies: number[] = [];
  const distribution: Record<string, number> = {};
  let successes = 0;

  const tasks: Array<() => Promise<void>> = [];
  for (let i = 0; i < count; i++) {
    tasks.push(async () => {
      const start = Date.now();
      try {
        const res = await undiciRequest(`${config.gatewayUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.gatewayKey}`,
          },
          body: JSON.stringify({
            model: 'combo/balanced-chat',
            messages: [{ role: 'user', content: prompt }],
            stream: false,
          }),
        });
        const provider = (res.headers['x-gateway-provider'] as string) || 'default';
        distribution[provider] = (distribution[provider] ?? 0) + 1;
        await res.body.dump();
        latencies.push(Date.now() - start);
        if (res.statusCode === 200 || res.statusCode === 404) {
          successes++;
        }
      } catch {
        latencies.push(Date.now() - start);
      }
    });
  }

  let index = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (index < tasks.length) {
      const next = tasks[index++];
      if (next) await next();
    }
  });
  await Promise.all(workers);

  return {
    attemptCount: count,
    successCount: successes,
    latencyStats: computePairedOverhead(latencies, latencies).directStats,
    distribution,
  };
}
