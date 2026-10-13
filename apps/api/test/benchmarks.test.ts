import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secret } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { closeDb } from '../src/db/client.js';
import { generateGatewayKey } from '../src/services/key-service.js';
import { PRESETS } from '../src/providers/presets.js';
import { buildServer } from '../src/server.js';
import { setSnapshotManager, SnapshotManager, type ConfigSnapshot } from '../src/snapshot/index.js';
import { defaultKeyRateLimiter } from '../src/services/rate-limiter.js';
import { createFakeUpstreamServer } from '../../../tools/fake-upstream/src/server.js';
import { runFullBenchmark } from '../../../tools/bench/src/index.js';

describe('Phase 14: Performance Benchmark Suite (§6.15, Profiles A–I)', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let serverPort: number;
  let originalFakeUrl: string;

  const generatedKey = generateGatewayKey('dev', 'Bench Key', {
    scope: null,
  });
  const testKeyId = generatedKey.id;
  const testKeyHash = generatedKey.keyHash;
  const rawGatewayKey = generatedKey.rawKey;

  beforeAll(async () => {
    loadConfig();
    defaultKeyRateLimiter.setMaxUnits(50_000);
    defaultKeyRateLimiter.reset();

    fakeUpstream = await createFakeUpstreamServer(0);

    originalFakeUrl = PRESETS['fake-upstream']!.baseUrl;
    PRESETS['fake-upstream']!.baseUrl = fakeUpstream.url;

    const accountsMap = new Map();
    accountsMap.set('acc-bench-primary', {
      id: 'acc-bench-primary',
      provider: 'fake-upstream',
      label: 'Bench Primary',
      credentials: Secret.from('bench-key-1'),
      encKeyVersion: 'v1',
      priority: 10,
      enabled: true,
      status: 'active',
      lastCheckedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      baseUrl: fakeUpstream.url,
      authHeader: 'bearer',
      quirks: {},
    });

    const modelsMap = new Map();
    modelsMap.set('fake-upstream/gpt-4o', {
      id: 'fake-upstream/gpt-4o',
      provider: 'fake-upstream',
      modelId: 'gpt-4o',
      displayName: 'GPT-4o',
      contextLimit: null,
      capabilities: { chat: true, stream: true, tools: null, vision: null },
      enabled: true,
      source: 'manual',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const combosMap = new Map();
    combosMap.set('default', {
      id: 'combo/default',
      name: 'Default Combo',
      strategy: 'priority',
      description: null,
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      policy: {
        deadlineMs: 10000,
        ttftTimeoutMs: 3000,
        maxAttempts: 2,
        allowFallback: true,
        requiredCapabilities: [],
        allowUnknownCapabilities: true,
      },
      candidates: [
        {
          id: 'cand-1',
          comboId: 'combo/default',
          position: 1,
          provider: 'fake-upstream',
          modelId: 'gpt-4o',
          accountAllowlist: null,
          settings: null,
        },
      ],
    });

    combosMap.set('compare-three', {
      id: 'combo/compare-three',
      name: 'compare-three',
      strategy: 'parallel_compare',
      strategyConfig: { wait: 'all' },
      description: '3-way parallel comparison',
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      policy: {
        deadlineMs: 10000,
        ttftTimeoutMs: 3000,
        maxAttempts: 1,
        allowFallback: false,
        requiredCapabilities: [],
        allowUnknownCapabilities: true,
      },
      candidates: [
        { id: 'c1', comboId: 'combo/compare-three', position: 1, provider: 'fake-upstream', modelId: 'gpt-4o' },
        { id: 'c2', comboId: 'combo/compare-three', position: 2, provider: 'fake-upstream', modelId: 'gpt-4o' },
        { id: 'c3', comboId: 'combo/compare-three', position: 3, provider: 'fake-upstream', modelId: 'gpt-4o' },
      ],
    });

    combosMap.set('synth-answer', {
      id: 'combo/synth-answer',
      name: 'synth-answer',
      strategy: 'synthesis',
      strategyConfig: {
        synthesizer: { provider: 'fake-upstream', modelId: 'gpt-4o' },
      },
      description: 'synthesis orchestrator',
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      policy: {
        deadlineMs: 10000,
        ttftTimeoutMs: 3000,
        maxAttempts: 1,
        allowFallback: false,
        requiredCapabilities: [],
        allowUnknownCapabilities: true,
      },
      candidates: [
        { id: 'c1', comboId: 'combo/synth-answer', position: 1, provider: 'fake-upstream', modelId: 'gpt-4o' },
        { id: 'c2', comboId: 'combo/synth-answer', position: 2, provider: 'fake-upstream', modelId: 'gpt-4o' },
      ],
    });

    combosMap.set('pipeline-three', {
      id: 'combo/pipeline-three',
      name: 'pipeline-three',
      strategy: 'pipeline',
      strategyConfig: {
        stages: [
          { id: 'stage1', use_group: 'gen', input: '{{messages}}' },
          { id: 'stage2', use_group: 'review', input: '{{stage.stage1.output}}' },
        ],
      },
      description: 'multi-stage pipeline',
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      policy: {
        deadlineMs: 10000,
        ttftTimeoutMs: 3000,
        maxAttempts: 1,
        allowFallback: false,
        requiredCapabilities: [],
        allowUnknownCapabilities: true,
      },
      candidates: [
        { id: 'c1', comboId: 'combo/pipeline-three', position: 1, provider: 'fake-upstream', modelId: 'gpt-4o', group: 'gen' },
        { id: 'c2', comboId: 'combo/pipeline-three', position: 2, provider: 'fake-upstream', modelId: 'gpt-4o', group: 'review' },
      ],
    });

    combosMap.set('balanced-chat', {
      id: 'combo/balanced-chat',
      name: 'balanced-chat',
      strategy: 'weighted',
      strategyConfig: {
        weights: {
          'acc-bench-primary': 1,
        },
      },
      description: 'weighted balancing',
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      policy: {
        deadlineMs: 10000,
        ttftTimeoutMs: 3000,
        maxAttempts: 1,
        allowFallback: false,
        requiredCapabilities: [],
        allowUnknownCapabilities: true,
      },
      candidates: [
        { id: 'c1', comboId: 'combo/balanced-chat', position: 1, provider: 'fake-upstream', modelId: 'gpt-4o' },
      ],
    });

    const keysMap = new Map();
    keysMap.set(testKeyId, {
      id: testKeyId,
      keyHash: testKeyHash,
      label: 'Bench Key',
      scope: null,
      rateLimit: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: new Date(),
      lastUsedAt: null,
    });

    const snapshot: ConfigSnapshot = {
      version: 1,
      loadedAt: new Date(),
      stale: false,
      staleSince: null,
      accounts: accountsMap,
      models: modelsMap,
      combos: combosMap,
      apiKeys: keysMap,
      settings: { environment: 'dev', config_version: 1 },
    };

    setSnapshotManager({
      getSnapshot: () => snapshot,
      refresh: async () => Promise.resolve(),
      isReady: () => true,
      startPolling: () => {},
      stopPolling: () => {},
    } as unknown as SnapshotManager);

    server = await buildServer({ rateLimitMax: 100_000 });
    await server.listen({ port: 0, host: '127.0.0.1' });
    const address = server.server.address();
    serverPort = typeof address === 'object' && address ? address.port : 3000;
  });

  afterAll(async () => {
    PRESETS['fake-upstream']!.baseUrl = originalFakeUrl;
    await server.close();
    await fakeUpstream.close();
    await closeDb();
  });

  it('executes Profiles A through I and generates docs/benchmarks.md with measured evidence', async () => {
    const report = await runFullBenchmark({
      gatewayUrl: `http://127.0.0.1:${serverPort}`,
      directUrl: fakeUpstream.url,
      gatewayKey: rawGatewayKey,
    });

    expect(report).toContain('# Performance Benchmark Report');
    expect(report).toContain('NFR-P1 (Gateway Overhead)');
    expect(report).toContain('NFR-P4 (TTFT Overhead)');
    expect(report).toContain('NFR-P2 (Memory Profile)');
    expect(report).toContain('Profile F: 3-Way Parallel Comparison');
    expect(report).toContain('Profile G: Synthesis Orchestrator');
    expect(report).toContain('Profile H: 3-Stage Pipeline');
    expect(report).toContain('Profile I: Weighted Load Balancing');

    // Persist benchmark results into docs/benchmarks.md
    const reportPath = path.resolve(process.cwd(), 'docs/benchmarks.md');
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, report, 'utf8');

    expect(fs.existsSync(reportPath)).toBe(true);
    const savedContent = fs.readFileSync(reportPath, 'utf8');
    expect(savedContent.length).toBeGreaterThan(500);
  }, 90000);
});
