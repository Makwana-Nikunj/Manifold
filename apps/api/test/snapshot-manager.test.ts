import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EnvironmentConfigSchema, type EnvironmentConfig } from '@manifold/shared';
import { encryptCredentials, type KeyRing } from '../src/crypto/encryption.js';
import {
  accountsRepo,
  combosRepo,
  keysRepo,
  modelsRepo,
  providerSettingsRepo,
  settingsRepo,
  type GatewayDb,
} from '../src/db/repositories.js';
import { SnapshotManager } from '../src/snapshot/manager.js';

describe('SnapshotManager', () => {
  const keyV1 = crypto.randomBytes(32);
  const keyring: KeyRing = { v1: keyV1 };
  const encKeysJson = JSON.stringify({ v1: keyV1.toString('base64') });

  const mockConfig: EnvironmentConfig = EnvironmentConfigSchema.parse({
    NODE_ENV: 'test',
    APP_ENV: 'dev',
    PORT: 3000,
    PUBLIC_ORIGIN: 'http://localhost:3000',
    DATABASE_URL: 'postgres://mock/db',
    ENC_KEYS: encKeysJson,
    ENC_CURRENT_VERSION: 'v1',
    SESSION_SECRET: 'test_session_secret_at_least_32_characters_long',
    ADMIN_PASSWORD_HASH: 'testhash',
    MAX_UPSTREAM_CONCURRENCY: 32,
    USAGE_RETENTION_DAYS: 30,
    ENABLE_NEW_STRATEGIES: false,
  });

  const mockDb = {} as unknown as GatewayDb;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('builds a snapshot and decrypts credentials into Secret wrappers', async () => {
    const rawApiKey = 'sk-mock-key-12345';
    const encryptedCreds = encryptCredentials(rawApiKey, 'acc_test', 'v1', keyring);

    vi.spyOn(settingsRepo, 'getConfigVersion').mockResolvedValue(5);
    vi.spyOn(settingsRepo, 'getEnvironment').mockResolvedValue('dev');
    vi.spyOn(accountsRepo, 'getAll').mockResolvedValue([
      {
        id: 'acc_test',
        provider: 'openai',
        label: 'Test OpenAI',
        credentialsEnc: encryptedCreds,
        encKeyVersion: 'v1',
        priority: 1,
        enabled: true,
        status: 'active',
        lastCheckedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    vi.spyOn(modelsRepo, 'getAll').mockResolvedValue([
      {
        id: 'model_1',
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
        source: 'manual',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    vi.spyOn(combosRepo, 'getAllWithCandidates').mockResolvedValue([]);
    vi.spyOn(providerSettingsRepo, 'getAll').mockResolvedValue([
      {
        provider: 'openai',
        autoFetchModels: true,
        autoSyncModels: false,
        autoHideFailedModels: true,
        noticeAck: null,
        updatedAt: new Date(),
      },
    ]);
    vi.spyOn(keysRepo, 'getAll').mockResolvedValue([
      {
        id: 'key123',
        label: 'test key',
        keyHash: 'hash123',
        scope: null,
        createdAt: new Date(),
        lastUsedAt: null,
        expiresAt: null,
        revokedAt: null,
      },
    ]);

    const manager = new SnapshotManager({ db: mockDb, config: mockConfig });
    expect(manager.getSnapshot()).toBeNull();

    const snapshot = await manager.refresh();

    expect(snapshot.version).toBe(5);
    expect(snapshot.stale).toBe(false);
    expect(snapshot.accounts.has('acc_test')).toBe(true);

    const account = snapshot.accounts.get('acc_test')!;
    expect(account.credentials.unwrap()).toBe(rawApiKey);
    expect(account.credentials.toString()).toBe('[redacted]');

    expect(snapshot.models.has('openai/gpt-4o')).toBe(true);
    expect(snapshot.apiKeys.has('key123')).toBe(true);
    expect(snapshot.providerSettings?.get('openai')?.autoFetchModels).toBe(true);
  });

  it('preserves last-known-good snapshot and sets stale flag on refresh failure', async () => {
    vi.spyOn(settingsRepo, 'getConfigVersion')
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error('Neon database unreachable'));

    vi.spyOn(settingsRepo, 'getEnvironment').mockResolvedValue('dev');
    vi.spyOn(accountsRepo, 'getAll').mockResolvedValue([]);
    vi.spyOn(modelsRepo, 'getAll').mockResolvedValue([]);
    vi.spyOn(combosRepo, 'getAllWithCandidates').mockResolvedValue([]);
    vi.spyOn(providerSettingsRepo, 'getAll').mockResolvedValue([
      {
        provider: 'openai',
        autoFetchModels: true,
        autoSyncModels: false,
        autoHideFailedModels: true,
        noticeAck: null,
        updatedAt: new Date(),
      },
    ]);
    vi.spyOn(keysRepo, 'getAll').mockResolvedValue([]);

    const manager = new SnapshotManager({ db: mockDb, config: mockConfig });

    // Initial successful load
    await manager.refresh();
    expect(manager.getSnapshot()?.stale).toBe(false);

    // Subsequent failed refresh
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const snapshotAfterFailure = await manager.refresh();

    expect(snapshotAfterFailure.stale).toBe(true);
    expect(snapshotAfterFailure.staleSince).toBeInstanceOf(Date);
    expect(manager.getSnapshot()?.stale).toBe(true);
    expect(stderrSpy).toHaveBeenCalled();
  });

  it('immediately patches a key revoked in the in-memory snapshot', async () => {
    vi.spyOn(settingsRepo, 'getConfigVersion').mockResolvedValue(1);
    vi.spyOn(settingsRepo, 'getEnvironment').mockResolvedValue('dev');
    vi.spyOn(accountsRepo, 'getAll').mockResolvedValue([]);
    vi.spyOn(modelsRepo, 'getAll').mockResolvedValue([]);
    vi.spyOn(combosRepo, 'getAllWithCandidates').mockResolvedValue([]);
    vi.spyOn(providerSettingsRepo, 'getAll').mockResolvedValue([
      {
        provider: 'openai',
        autoFetchModels: true,
        autoSyncModels: false,
        autoHideFailedModels: true,
        noticeAck: null,
        updatedAt: new Date(),
      },
    ]);
    vi.spyOn(keysRepo, 'getAll').mockResolvedValue([
      {
        id: 'key-to-revoke',
        label: 'Active Key',
        keyHash: 'hash',
        scope: null,
        createdAt: new Date(),
        lastUsedAt: null,
        expiresAt: null,
        revokedAt: null,
      },
    ]);

    const manager = new SnapshotManager({ db: mockDb, config: mockConfig });
    await manager.refresh();

    expect(manager.getSnapshot()?.apiKeys.get('key-to-revoke')?.revokedAt).toBeNull();

    const revokedTime = new Date();
    manager.patchKeyRevoked('key-to-revoke', revokedTime);

    expect(manager.getSnapshot()?.apiKeys.get('key-to-revoke')?.revokedAt).toEqual(revokedTime);
  });

  it('uses 1-hour default refresh interval and skips timer when refreshIntervalMs is 0', async () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const managerDefault = new SnapshotManager({ db: mockDb, config: mockConfig });
    managerDefault.startPeriodicRefresh();
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 3_600_000);
    managerDefault.stopPeriodicRefresh();

    setIntervalSpy.mockClear();
    const managerDisabled = new SnapshotManager({
      db: mockDb,
      config: mockConfig,
      refreshIntervalMs: 0,
    });
    managerDisabled.startPeriodicRefresh();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    managerDisabled.stopPeriodicRefresh();
  });
});
