import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { loadConfig } from '../config/index.js';
import { encryptCredentials, parseKeyRing } from '../crypto/encryption.js';
import { initDb } from '../db/client.js';
import { accountsRepo, keysRepo, settingsRepo } from '../db/repositories.js';
import { generateGatewayKey } from '../services/key-service.js';

async function bootstrap() {
  const config = loadConfig();
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  process.stdout.write(`=== Personal AI Gateway Bootstrap (${config.APP_ENV}) ===\n\n`);

  try {
    const { db, pool } = initDb({ config });
    const keyring = parseKeyRing(config.ENC_KEYS);

    // 1. Confirm or read environment setting
    process.stdout.write(`Setting environment to: ${config.APP_ENV}\n`);
    await settingsRepo.set(db, 'environment', { environment: config.APP_ENV });

    // 2. Read provider account credentials securely from stdin
    process.stdout.write('\n--- Initial Provider Account ---\n');
    const providerPreset =
      (await rl.question('Provider preset (default: openai): ')).trim() || 'openai';
    const accountLabel =
      (await rl.question('Account label (default: Primary Provider Account): ')).trim() ||
      'Primary Provider Account';

    const rawCredential = (await rl.question(`Enter API key for ${providerPreset}: `)).trim();

    if (!rawCredential) {
      throw new Error('Provider credential cannot be empty.');
    }

    const accountId = crypto.randomUUID();
    const encryptedCreds = encryptCredentials(
      rawCredential,
      accountId,
      config.ENC_CURRENT_VERSION,
      keyring,
    );

    await accountsRepo.create(
      db,
      {
        id: accountId,
        provider: providerPreset,
        label: accountLabel,
        credentialsEnc: encryptedCreds,
        encKeyVersion: config.ENC_CURRENT_VERSION,
        priority: 1,
        enabled: true,
        status: 'active',
      },
      {
        action: 'bootstrap_provider_account',
        actor: 'bootstrap-operator',
        targetType: 'provider_account',
        targetId: accountId,
      },
    );

    // 3. Create initial Gateway API Key
    process.stdout.write('\n--- Initial Gateway Key ---\n');
    const keyLabel =
      (await rl.question('Gateway key label (default: Initial Gateway Key): ')).trim() ||
      'Initial Gateway Key';

    const gatewayKey = generateGatewayKey(config.APP_ENV, keyLabel);

    await keysRepo.create(
      db,
      {
        id: gatewayKey.id,
        label: gatewayKey.label,
        keyHash: gatewayKey.keyHash,
        scope: null,
        expiresAt: null,
      },
      {
        action: 'bootstrap_gateway_key',
        actor: 'bootstrap-operator',
        targetType: 'api_key',
        targetId: gatewayKey.id,
      },
    );

    process.stdout.write('\n=======================================================\n');
    process.stdout.write('🎉 Bootstrap completed successfully!\n\n');
    process.stdout.write('YOUR INITIAL GATEWAY API KEY:\n');
    process.stdout.write(`👉  ${gatewayKey.rawKey}\n\n`);
    process.stdout.write('⚠️  Store this key securely now. It is hashed at rest and\n');
    process.stdout.write('   will NEVER be shown again.\n');
    process.stdout.write('=======================================================\n\n');

    await pool.end();
  } finally {
    rl.close();
  }
}

bootstrap().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`\n❌ Bootstrap failed: ${msg}\n`);
  process.exit(1);
});
