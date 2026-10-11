import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/index.js';
import { decryptCredentials, encryptCredentials, parseKeyRing } from '../src/crypto/encryption.js';
import { closeDb, initDb, type GatewayDb } from '../src/db/client.js';
import { accountsRepo } from '../src/db/repositories.js';
import { reencryptAccounts } from '../src/scripts/reencrypt.js';

describe('Phase 6: Key Rotation, Recovery, and Re-encryption Suite (Task 6.6, §9.6)', () => {
  let db: GatewayDb;
  const v1Key = crypto.randomBytes(32).toString('base64');
  const v2Key = crypto.randomBytes(32).toString('base64');

  const rawKeyring = JSON.stringify({
    v1: v1Key,
    v2: v2Key,
  });

  const parsedKeyring = parseKeyRing(rawKeyring);
  const testAccountId = `rot-acc-${crypto.randomBytes(4).toString('hex')}`;
  const testPlaintextKey = 'sk-provider-secret-credential-456';

  beforeAll(() => {
    const config = loadConfig();
    const init = initDb({ config });
    db = init.db;
  });

  afterAll(async () => {
    // Cleanup created test account
    try {
      await accountsRepo.delete(db, testAccountId, {
        action: 'cleanup_test_account',
        actor: 'test',
        targetType: 'provider_account',
        targetId: testAccountId,
      });
    } catch {
      // Ignore
    }
    await closeDb();
  });

  it('proves multi-version keyring encryption and decryption across v1 and v2', () => {
    const encV1 = encryptCredentials(testPlaintextKey, testAccountId, 'v1', parsedKeyring);
    const decryptedV1 = decryptCredentials(encV1, testAccountId, 'v1', parsedKeyring);
    expect(decryptedV1.unwrap()).toBe(testPlaintextKey);

    const encV2 = encryptCredentials(testPlaintextKey, testAccountId, 'v2', parsedKeyring);
    const decryptedV2 = decryptCredentials(encV2, testAccountId, 'v2', parsedKeyring);
    expect(decryptedV2.unwrap()).toBe(testPlaintextKey);
  });

  it('rotates account credentials from v1 to v2 using reencryptAccounts script function', async () => {
    // 1. Create account with v1 encryption
    const encryptedV1 = encryptCredentials(testPlaintextKey, testAccountId, 'v1', parsedKeyring);

    await accountsRepo.create(
      db,
      {
        id: testAccountId,
        provider: 'openai',
        label: 'Rotation Test Account',
        credentialsEnc: encryptedV1,
        encKeyVersion: 'v1',
        priority: 0,
        enabled: true,
        status: 'active',
      },
      {
        action: 'create_test_account',
        actor: 'test',
        targetType: 'provider_account',
        targetId: testAccountId,
      },
    );

    // Verify it is on v1
    const created = await accountsRepo.getById(db, testAccountId);
    expect(created?.encKeyVersion).toBe('v1');

    // 2. Run re-encryption with targetVersion = 'v2'
    const result = await reencryptAccounts(db, {
      targetVersion: 'v2',
      rawKeyRing: rawKeyring,
      accountIds: [testAccountId],
    });

    expect(result.targetVersion).toBe('v2');
    expect(result.reencrypted).toBeGreaterThanOrEqual(1);

    // 3. Verify account in database is now on v2
    const updated = await accountsRepo.getById(db, testAccountId);
    expect(updated?.encKeyVersion).toBe('v2');

    // 4. Verify credentials can be decrypted with v2
    const decrypted = decryptCredentials(
      updated!.credentialsEnc,
      testAccountId,
      'v2',
      parsedKeyring,
    );
    expect(decrypted.unwrap()).toBe(testPlaintextKey);
  });
});
