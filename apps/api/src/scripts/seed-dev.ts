import { loadConfig } from '../config/index.js';
import { encryptCredentials, parseKeyRing } from '../crypto/encryption.js';
import { initDb } from '../db/client.js';
import {
  accountsRepo,
  combosRepo,
  keysRepo,
  modelsRepo,
  settingsRepo,
} from '../db/repositories.js';
import { generateGatewayKey } from '../services/key-service.js';

async function seedDev() {
  const config = loadConfig();

  if (config.APP_ENV !== 'dev') {
    throw new Error('FATAL: seed:dev can ONLY be executed when APP_ENV=dev.');
  }

  process.stdout.write(
    `🌱 Seeding development database (${config.DATABASE_URL.split('@')[1]})...\n`,
  );

  const { db, pool } = initDb({ config });
  const keyring = parseKeyRing(config.ENC_KEYS);
  const auditActor = 'developer-seed';

  try {
    // 1. Set environment setting
    await settingsRepo.set(db, 'environment', { environment: 'dev' });

    // 2. Seed Mock Provider Accounts
    const openaiCreds = encryptCredentials(
      'sk-mock-dev-openai-key-for-testing',
      'acc_dev_openai',
      config.ENC_CURRENT_VERSION,
      keyring,
    );

    await accountsRepo.create(
      db,
      {
        id: 'acc_dev_openai',
        provider: 'openai',
        label: 'Dev OpenAI Account',
        credentialsEnc: openaiCreds,
        encKeyVersion: config.ENC_CURRENT_VERSION,
        priority: 1,
        enabled: true,
        status: 'active',
      },
      {
        action: 'seed_account',
        actor: auditActor,
        targetType: 'provider_account',
        targetId: 'acc_dev_openai',
      },
    );

    const anthropicCreds = encryptCredentials(
      'sk-mock-dev-anthropic-key-for-testing',
      'acc_dev_anthropic',
      config.ENC_CURRENT_VERSION,
      keyring,
    );

    await accountsRepo.create(
      db,
      {
        id: 'acc_dev_anthropic',
        provider: 'anthropic',
        label: 'Dev Anthropic Account',
        credentialsEnc: anthropicCreds,
        encKeyVersion: config.ENC_CURRENT_VERSION,
        priority: 2,
        enabled: true,
        status: 'active',
      },
      {
        action: 'seed_account',
        actor: auditActor,
        targetType: 'provider_account',
        targetId: 'acc_dev_anthropic',
      },
    );

    // 3. Seed Models
    await modelsRepo.upsert(
      db,
      {
        id: 'model_openai_gpt4o',
        provider: 'openai',
        modelId: 'gpt-4o',
        displayName: 'GPT-4o',
        contextLimit: 128000,
        capabilities: { chat: true, stream: true, tools: true, vision: true },
        enabled: true,
        source: 'manual',
      },
      {
        action: 'seed_model',
        actor: auditActor,
        targetType: 'model',
        targetId: 'openai/gpt-4o',
      },
    );

    await modelsRepo.upsert(
      db,
      {
        id: 'model_openai_gpt4o_mini',
        provider: 'openai',
        modelId: 'gpt-4o-mini',
        displayName: 'GPT-4o Mini',
        contextLimit: 128000,
        capabilities: { chat: true, stream: true, tools: true, vision: true },
        enabled: true,
        source: 'manual',
      },
      {
        action: 'seed_model',
        actor: auditActor,
        targetType: 'model',
        targetId: 'openai/gpt-4o-mini',
      },
    );

    await modelsRepo.upsert(
      db,
      {
        id: 'model_anthropic_claude35_sonnet',
        provider: 'anthropic',
        modelId: 'claude-3-5-sonnet',
        displayName: 'Claude 3.5 Sonnet',
        contextLimit: 200000,
        capabilities: { chat: true, stream: true, tools: true, vision: true },
        enabled: true,
        source: 'manual',
      },
      {
        action: 'seed_model',
        actor: auditActor,
        targetType: 'model',
        targetId: 'anthropic/claude-3-5-sonnet',
      },
    );

    // 4. Seed Combo
    await combosRepo.upsertCombo(
      db,
      {
        id: 'combo_fast_chat',
        name: 'fast-chat',
        description: 'Fast chat fallback chain (mini -> full)',
        enabled: true,
        policy: {
          maxAttempts: 2,
          deadlineMs: 30000,
          ttftTimeoutMs: 5000,
          allowFallback: true,
          requiredCapabilities: ['chat', 'stream'],
          allowUnknownCapabilities: false,
        },
      },
      [
        {
          provider: 'openai',
          modelId: 'gpt-4o-mini',
          accountAllowlist: null,
          settings: null,
        },
        {
          provider: 'openai',
          modelId: 'gpt-4o',
          accountAllowlist: null,
          settings: null,
        },
      ],
      {
        action: 'seed_combo',
        actor: auditActor,
        targetType: 'combo',
        targetId: 'fast-chat',
      },
    );

    // 5. Seed Developer Gateway Key
    const devKey = generateGatewayKey('dev', 'dev-local-client');
    await keysRepo.create(
      db,
      {
        id: devKey.id,
        label: devKey.label,
        keyHash: devKey.keyHash,
        scope: null,
        expiresAt: null,
      },
      {
        action: 'seed_key',
        actor: auditActor,
        targetType: 'api_key',
        targetId: devKey.id,
      },
    );

    process.stdout.write('\n✅ Dev seed completed successfully!\n');
    process.stdout.write(`🔑 Seed Gateway Key (store this for testing):\n   ${devKey.rawKey}\n\n`);
  } finally {
    await pool.end();
  }
}

seedDev().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`❌ Seed failed: ${msg}\n`);
  process.exit(1);
});
