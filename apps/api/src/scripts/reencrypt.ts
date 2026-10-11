import { and, eq, inArray, ne } from 'drizzle-orm';
import { getConfig, loadConfig } from '../config/index.js';
import { decryptCredentials, encryptCredentials, parseKeyRing } from '../crypto/encryption.js';
import { closeDb, initDb, type GatewayDb } from '../db/client.js';
import { withConfigTransaction } from '../db/repositories.js';
import { providerAccounts } from '../db/schema.js';
import { logger } from '../observability/index.js';

export interface ReencryptResult {
  inspected: number;
  reencrypted: number;
  targetVersion: string;
}

/**
 * Re-encrypts all provider accounts encrypted with an older key version
 * to the currently configured ENC_CURRENT_VERSION (§9.6, Task 6.6).
 */
export async function reencryptAccounts(
  db: GatewayDb,
  options?: { targetVersion?: string; rawKeyRing?: string; accountIds?: string[] },
): Promise<ReencryptResult> {
  const config = getConfig();
  const targetVersion = options?.targetVersion ?? config.ENC_CURRENT_VERSION;
  const rawKeyRing = options?.rawKeyRing ?? config.ENC_KEYS;
  const keyring = parseKeyRing(rawKeyRing);

  if (!keyring[targetVersion]) {
    throw new Error(`Target encryption key version "${targetVersion}" is not present in keyring`);
  }

  // Find all accounts not on targetVersion
  const baseCondition = ne(providerAccounts.encKeyVersion, targetVersion);
  const whereCondition =
    options?.accountIds && options.accountIds.length > 0
      ? and(baseCondition, inArray(providerAccounts.id, options.accountIds))
      : baseCondition;

  const outdatedAccounts = await db.select().from(providerAccounts).where(whereCondition);

  let reencryptedCount = 0;

  for (const account of outdatedAccounts) {
    const fromVersion = account.encKeyVersion;
    logger.info(
      { accountId: account.id, fromVersion, targetVersion },
      'Re-encrypting provider account credentials',
    );

    // 1. Decrypt using old version
    const secret = decryptCredentials(account.credentialsEnc, account.id, fromVersion, keyring);

    // 2. Re-encrypt with new version
    const newEncrypted = encryptCredentials(secret, account.id, targetVersion, keyring);

    // 3. Atomically update and write audit log
    await withConfigTransaction(
      db,
      {
        action: 'reencrypt_credentials',
        actor: 'reencrypt_script',
        targetType: 'provider_account',
        targetId: account.id,
        details: { fromVersion, toVersion: targetVersion },
      },
      async (tx) => {
        await tx
          .update(providerAccounts)
          .set({
            credentialsEnc: newEncrypted,
            encKeyVersion: targetVersion,
            updatedAt: new Date(),
          })
          .where(eq(providerAccounts.id, account.id));
      },
    );

    reencryptedCount++;
  }

  // Double-check verification
  const remaining = await db.select().from(providerAccounts).where(whereCondition);

  if (remaining.length > 0) {
    throw new Error(
      `Re-encryption verification failed: ${remaining.length} accounts still using legacy key versions`,
    );
  }

  return {
    inspected: outdatedAccounts.length,
    reencrypted: reencryptedCount,
    targetVersion,
  };
}

async function main(): Promise<void> {
  loadConfig();
  const config = getConfig();
  const { db } = initDb({ config });

  logger.info({ targetVersion: config.ENC_CURRENT_VERSION }, 'Starting database re-encryption job');

  try {
    const result = await reencryptAccounts(db);
    logger.info(
      {
        inspected: result.inspected,
        reencrypted: result.reencrypted,
        targetVersion: result.targetVersion,
      },
      'Re-encryption job finished successfully. All rows upgraded to current key version.',
    );
  } finally {
    await closeDb();
  }
}

const isDirectRun =
  Boolean(process.argv[1]) && process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/reencrypt.ts');

if (isDirectRun) {
  main().catch((err: unknown) => {
    logger.error({ err }, 'Re-encryption job failed');
    process.exit(1);
  });
}
