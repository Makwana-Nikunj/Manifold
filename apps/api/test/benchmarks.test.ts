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
import { createFakeUpstreamServer } from '../../../tools/fake-upstream/src/server.js';
import { runFullBenchmark } from '../../../tools/bench/src/index.js';

describe('Phase 6: Performance Benchmark Suite (§6.15, Task 6.1)', () => {
  let fakeUpstream: Awaited<ReturnType<typeof createFakeUpstreamServer>>;
  let server: Awaited<ReturnType<typeof buildServer>>;
  let serverPort: number;
  let originalFakeUrl: string;

  const generatedKey = generateGatewayKey('dev', 'Bench Key', {
    scope: { allowedCombos: ['combo/default'], allowedModels: ['fake/gpt-4o'] },
  });
  const testKeyId = generatedKey.id;
  const testKeyHash = generatedKey.keyHash;
  const rawGatewayKey = generatedKey.rawKey;

  beforeAll(async () => {
    loadConfig();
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

    const keysMap = new Map();
    keysMap.set(testKeyId, {
      id: testKeyId,
      keyHash: testKeyHash,
      label: 'Bench Key',
      scope: { allowedCombos: ['combo/default'], allowedModels: ['fake-upstream/gpt-4o'] },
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

    server = await buildServer();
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

  it('executes Profiles A through E and generates docs/benchmarks.md with measured evidence', async () => {
    const report = await runFullBenchmark({
      gatewayUrl: `http://127.0.0.1:${serverPort}`,
      directUrl: fakeUpstream.url,
      gatewayKey: rawGatewayKey,
    });

    expect(report).toContain('# Performance Benchmark Report');
    expect(report).toContain('NFR-P1 (Gateway Overhead)');
    expect(report).toContain('NFR-P4 (TTFT Overhead)');
    expect(report).toContain('NFR-P2 (Memory Profile)');

    // Persist benchmark results into docs/benchmarks.md
    const reportPath = path.resolve(process.cwd(), 'docs/benchmarks.md');
    fs.writeFileSync(reportPath, report, 'utf8');

    expect(fs.existsSync(reportPath)).toBe(true);
    const savedContent = fs.readFileSync(reportPath, 'utf8');
    expect(savedContent.length).toBeGreaterThan(500);
  }, 60000); // 60s timeout for full suite execution
});
