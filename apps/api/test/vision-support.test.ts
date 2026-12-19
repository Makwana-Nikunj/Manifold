import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secret } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { convertMessageContentToAntigravityParts } from '../src/providers/openai-compat-adapter.js';
import { buildServer } from '../src/server.js';
import { HealthState } from '../src/services/health-state.js';
import { planRoute } from '../src/services/planner.js';
import { setSnapshotManager, type ConfigSnapshot, type SnapshotManager } from '../src/snapshot/index.js';
import type { ValidatedChatRequest } from '../src/routes/v1/validation.js';

describe('Vision & screenshot support', () => {
  describe('convertMessageContentToAntigravityParts', () => {
    it('converts OpenAI text + base64 image_url parts into Gemini inlineData parts', () => {
      const parts = convertMessageContentToAntigravityParts([
        { type: 'text', text: 'Analyze this screenshot' },
        {
          type: 'image_url',
          image_url: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' },
        },
      ]);

      expect(parts).toEqual([
        { text: 'Analyze this screenshot' },
        {
          inlineData: {
            mimeType: 'image/png',
            data: 'iVBORw0KGgoAAAANSUhEUg==',
          },
        },
      ]);
    });

    it('handles plain strings, http image URLs, and empty arrays safely', () => {
      expect(convertMessageContentToAntigravityParts('hello')).toEqual([{ text: 'hello' }]);
      expect(
        convertMessageContentToAntigravityParts([
          { type: 'image_url', image_url: { url: 'https://example.com/screen.png' } },
        ]),
      ).toEqual([{ text: 'https://example.com/screen.png' }]);
      expect(convertMessageContentToAntigravityParts([])).toEqual([{ text: '' }]);
    });
  });

  describe('Combo vision capability routing', () => {
    const buildSnapshot = (allowUnknownCapabilities: boolean): ConfigSnapshot => {
      const now = new Date();
      return {
        version: 1,
        loadedAt: now,
        stale: false,
        staleSince: null,
        accounts: new Map([
          [
            'acc_or',
            {
              id: 'acc_or',
              provider: 'openrouter',
              label: 'OR',
              credentials: new Secret('sk-or-test'),
              encKeyVersion: 'v1',
              priority: 0,
              enabled: true,
              status: 'healthy',
              lastCheckedAt: now,
              createdAt: now,
              updatedAt: now,
            },
          ],
        ]),
        models: new Map([
          [
            'openrouter/free-unknown-vision',
            {
              id: 'openrouter/free-unknown-vision',
              provider: 'openrouter',
              modelId: 'free-unknown-vision',
              displayName: 'Free Unknown Vision',
              contextLimit: 128000,
              maxOutputTokens: null,
              capabilities: { chat: true, stream: true, tools: null, vision: null },
              priceInputPerMtok: 0,
              priceOutputPerMtok: 0,
              priceCurrency: 'USD',
              priceSource: null,
              priceUpdatedAt: null,
              enabled: true,
              visible: true,
              apiFormat: 'chat_completions',
              supportedEndpoints: ['chat'],
              source: 'discovered',
              lastTestAt: null,
              lastTestStatus: null,
              createdAt: now,
              updatedAt: now,
            },
          ],
          [
            'openrouter/no-vision',
            {
              id: 'openrouter/no-vision',
              provider: 'openrouter',
              modelId: 'no-vision',
              displayName: 'No Vision',
              contextLimit: 128000,
              maxOutputTokens: null,
              capabilities: { chat: true, stream: true, tools: null, vision: false },
              priceInputPerMtok: 0,
              priceOutputPerMtok: 0,
              priceCurrency: 'USD',
              priceSource: null,
              priceUpdatedAt: null,
              enabled: true,
              visible: true,
              apiFormat: 'chat_completions',
              supportedEndpoints: ['chat'],
              source: 'discovered',
              lastTestAt: null,
              lastTestStatus: null,
              createdAt: now,
              updatedAt: now,
            },
          ],
        ]),
        combos: new Map([
          [
            'vision-free',
            {
              id: 'combo_vision',
              name: 'vision-free',
              description: null,
              enabled: true,
              strategy: 'fallback',
              strategyConfig: null,
              budget: null,
              schemaVersion: 1,
              policy: {
                maxAttempts: 2,
                deadlineMs: 60000,
                ttftTimeoutMs: 15000,
                allowFallback: true,
                requiredCapabilities: ['chat'],
                allowUnknownCapabilities,
              },
              createdAt: now,
              updatedAt: now,
              candidates: [
                {
                  id: 'c1',
                  comboId: 'combo_vision',
                  position: 0,
                  provider: 'openrouter',
                  modelId: 'no-vision',
                  group: 'main',
                  weight: 1,
                  accountAllowlist: null,
                },
                {
                  id: 'c2',
                  comboId: 'combo_vision',
                  position: 1,
                  provider: 'openrouter',
                  modelId: 'free-unknown-vision',
                  group: 'main',
                  weight: 1,
                  accountAllowlist: null,
                },
              ],
            },
          ],
        ]),
        apiKeys: new Map(),
        settings: { environment: 'dev' },
        enableNewStrategies: false,
      };
    };

    const visionRequest: ValidatedChatRequest = {
      model: 'combo/vision-free',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is in this screenshot?' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
      ],
    };

    it('includes vision: null candidates when allowUnknownCapabilities is true and excludes vision: false', () => {
      const plan = planRoute(
        'combo/vision-free',
        visionRequest,
        buildSnapshot(true),
        new HealthState(),
      );
      expect(plan.candidates.map((c) => c.modelId)).toEqual(['free-unknown-vision']);
    });

    it('excludes vision: null candidates when allowUnknownCapabilities is false', () => {
      expect(() =>
        planRoute('combo/vision-free', visionRequest, buildSnapshot(false), new HealthState()),
      ).toThrowError(/No eligible provider accounts/);
    });
  });

  describe('Route-level body limits (10 MiB inference, 1 MiB default)', () => {
    let server: Awaited<ReturnType<typeof buildServer>>;

    beforeAll(async () => {
      process.env['NODE_ENV'] = 'test';
      process.env['APP_ENV'] = 'dev';
      process.env['PUBLIC_ORIGIN'] = 'http://localhost:3000';
      process.env['DATABASE_URL'] = 'postgres://user:pass@localhost:5432/manifold_dev';
      process.env['ENC_KEYS'] = '{"v1":"DEV_ONLY_REPLACE_ME_base64_32_bytes=="}';
      process.env['ENC_CURRENT_VERSION'] = 'v1';
      process.env['SESSION_SECRET'] = '12345678901234567890123456789012';
      process.env['ADMIN_PASSWORD_HASH'] = '$argon2id$v=19$m=65536,t=3,p=4$REPLACE_ME';

      loadConfig();
      const now = new Date();
      const snapshot: ConfigSnapshot = {
        version: 1,
        loadedAt: now,
        stale: false,
        staleSince: null,
        accounts: new Map(),
        models: new Map(),
        combos: new Map(),
        apiKeys: new Map(),
        settings: { environment: 'dev' },
        enableNewStrategies: false,
      };
      setSnapshotManager({
        getSnapshot: () => snapshot,
      } as unknown as SnapshotManager);

      server = await buildServer();
      await server.ready();
    });

    afterAll(async () => {
      if (server) await server.close();
    });

    it('accepts >1 MiB payload on /v1/chat/completions and /v1/messages (auth checked, not 413) while keeping /api/admin/login at 1 MiB', async () => {
      const twoMbBase64 = 'A'.repeat(2 * 1024 * 1024);

      const chatRes = await server.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        payload: {
          model: 'openai/gpt-4o',
          messages: [
            {
              role: 'user',
              content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${twoMbBase64}` } }],
            },
          ],
        },
      });
      expect(chatRes.statusCode).toBe(401);

      const messagesRes = await server.inject({
        method: 'POST',
        url: '/v1/messages',
        payload: {
          model: 'openai/gpt-4o',
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'image',
                  source: { type: 'base64', media_type: 'image/png', data: twoMbBase64 },
                },
              ],
            },
          ],
        },
      });
      expect(messagesRes.statusCode).toBe(401);

      const adminRes = await server.inject({
        method: 'POST',
        url: '/api/admin/login',
        payload: { password: twoMbBase64 },
      });
      expect(adminRes.statusCode).toBe(413);
    });
  });
});
