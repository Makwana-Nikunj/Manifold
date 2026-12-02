import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Secret } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import * as dbClient from '../src/db/client.js';
import { buildServer } from '../src/server.js';
import { createSessionToken, SESSION_COOKIE_NAME } from '../src/services/admin-auth.js';
import { setSnapshotManager, type ConfigSnapshot, type SnapshotManager } from '../src/snapshot/index.js';

describe('Admin config GET endpoints serve from ConfigSnapshot with zero DB queries', () => {
  let server: Awaited<ReturnType<typeof buildServer>>;
  let sessionCookie: string;
  let mockSnapshot: ConfigSnapshot;

  beforeAll(async () => {
    process.env['NODE_ENV'] = 'test';
    process.env['APP_ENV'] = 'dev';
    process.env['PUBLIC_ORIGIN'] = 'http://localhost:3000';
    process.env['DATABASE_URL'] = 'postgres://user:pass@localhost:5432/manifold_dev';
    process.env['ENC_KEYS'] = '{"v1":"DEV_ONLY_REPLACE_ME_base64_32_bytes=="}';
    process.env['ENC_CURRENT_VERSION'] = 'v1';
    process.env['SESSION_SECRET'] = '12345678901234567890123456789012';
    process.env['ADMIN_PASSWORD_HASH'] = '$argon2id$v=19$m=65536,t=3,p=4$REPLACE_ME';

    const config = loadConfig();
    const token = createSessionToken(config.SESSION_SECRET);
    sessionCookie = `${SESSION_COOKIE_NAME}=${token}`;

    const now = new Date();
    mockSnapshot = {
      version: 7,
      loadedAt: now,
      stale: false,
      staleSince: null,
      accounts: new Map([
        [
          'acc_1',
          {
            id: 'acc_1',
            provider: 'openai',
            label: 'Primary OpenAI',
            credentials: new Secret('sk-secret-value'),
            encKeyVersion: 'v1',
            priority: 1,
            enabled: true,
            status: 'healthy',
            authType: 'api_key',
            maskedIdentity: 'sk-s••••alue',
            oauthMeta: null,
            lastCheckedAt: now,
            lastTestAt: now,
            lastTestStatus: 'healthy',
            lastErrorCategory: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      ]),
      models: new Map([
        [
          'openai/gpt-4o',
          {
            id: 'openai/gpt-4o',
            provider: 'openai',
            modelId: 'gpt-4o',
            displayName: 'GPT-4o',
            contextLimit: 128000,
            maxOutputTokens: null,
            capabilities: { chat: true, stream: true, tools: true, vision: true },
            priceInputPerMtok: null,
            priceOutputPerMtok: null,
            priceCurrency: 'USD',
            priceSource: null,
            priceUpdatedAt: null,
            enabled: true,
            visible: true,
            apiFormat: 'chat_completions',
            supportedEndpoints: ['chat'],
            source: 'manual',
            lastTestAt: null,
            lastTestStatus: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      ]),
      combos: new Map([
        [
          'default',
          {
            id: 'combo_1',
            name: 'default',
            description: 'Default combo',
            enabled: true,
            strategy: 'fallback',
            strategyConfig: null,
            budget: null,
            schemaVersion: 1,
            policy: {
              maxAttempts: 3,
              deadlineMs: 60000,
              ttftTimeoutMs: 15000,
              allowFallback: true,
              requiredCapabilities: ['chat'],
              allowUnknownCapabilities: true,
            },
            createdAt: now,
            updatedAt: now,
            candidates: [
              {
                id: 'cand_1',
                comboId: 'combo_1',
                position: 0,
                provider: 'openai',
                modelId: 'gpt-4o',
                group: 'main',
                weight: 1,
                accountAllowlist: null,
              },
            ],
          },
        ],
      ]),
      apiKeys: new Map([
        [
          'key_1',
          {
            id: 'key_1',
            label: 'Dev Key',
            keyHash: 'secret-sha256-hash',
            scope: null,
            createdAt: now,
            lastUsedAt: null,
            expiresAt: null,
            revokedAt: null,
          },
        ],
      ]),
      providerSettings: new Map([
        [
          'openai',
          {
            provider: 'openai',
            autoFetchModels: true,
            autoSyncModels: false,
            autoHideFailedModels: true,
            noticeAck: null,
            updatedAt: now,
          },
        ],
      ]),
      settings: { environment: 'dev' },
      enableNewStrategies: false,
    };

    setSnapshotManager({
      getSnapshot: () => mockSnapshot,
    } as unknown as SnapshotManager);

    server = await buildServer();
    await server.ready();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (server) await server.close();
  });

  it('serves providers, providers/summary, provider settings, models, search, combos, keys, and settings without calling getDb()', async () => {
    const getDbSpy = vi.spyOn(dbClient, 'getDb').mockImplementation(() => {
      throw new Error('getDb() should not be called when snapshot is warm');
    });

    const providersRes = await server.inject({
      method: 'GET',
      url: '/api/admin/providers',
      headers: { cookie: sessionCookie },
    });
    expect(providersRes.statusCode).toBe(200);
    const providers = providersRes.json();
    expect(providers).toHaveLength(1);
    expect(providers[0].id).toBe('acc_1');
    expect(providers[0].credentials).toBeUndefined();

    const summaryRes = await server.inject({
      method: 'GET',
      url: '/api/admin/providers/summary',
      headers: { cookie: sessionCookie },
    });
    expect(summaryRes.statusCode).toBe(200);
    const openaiSummary = summaryRes.json().providers.find((p: { id: string }) => p.id === 'openai');
    expect(openaiSummary.connectionCount).toBe(1);
    expect(openaiSummary.settings.autoFetchModels).toBe(true);

    const providerSettingsRes = await server.inject({
      method: 'GET',
      url: '/api/admin/providers/openai/settings',
      headers: { cookie: sessionCookie },
    });
    expect(providerSettingsRes.statusCode).toBe(200);
    expect(providerSettingsRes.json().autoFetchModels).toBe(true);

    const modelsRes = await server.inject({
      method: 'GET',
      url: '/api/admin/models',
      headers: { cookie: sessionCookie },
    });
    expect(modelsRes.statusCode).toBe(200);
    expect(modelsRes.json()).toHaveLength(1);

    const searchRes = await server.inject({
      method: 'GET',
      url: '/api/admin/models/search?q=gpt-4o',
      headers: { cookie: sessionCookie },
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().models[0].modelId).toBe('gpt-4o');

    const combosRes = await server.inject({
      method: 'GET',
      url: '/api/admin/combos',
      headers: { cookie: sessionCookie },
    });
    expect(combosRes.statusCode).toBe(200);
    expect(combosRes.json()[0].name).toBe('default');

    const keysRes = await server.inject({
      method: 'GET',
      url: '/api/admin/keys',
      headers: { cookie: sessionCookie },
    });
    expect(keysRes.statusCode).toBe(200);
    expect(keysRes.json()[0].id).toBe('key_1');
    expect(keysRes.json()[0].keyHash).toBeUndefined();

    const settingsRes = await server.inject({
      method: 'GET',
      url: '/api/admin/settings',
      headers: { cookie: sessionCookie },
    });
    expect(settingsRes.statusCode).toBe(200);
    expect(settingsRes.json().config_version).toBe(7);
    expect(settingsRes.json().environment).toBe('dev');

    expect(getDbSpy).not.toHaveBeenCalled();
  });
});
