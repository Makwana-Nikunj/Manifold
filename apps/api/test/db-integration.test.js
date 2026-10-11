import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/index.js';
import { initDb, closeDb } from '../src/db/client.js';
import { settingsRepo, withConfigTransaction, } from '../src/db/repositories.js';
import { SnapshotManager } from '../src/snapshot/manager.js';
describe('Database & Transaction Integration', () => {
    let db;
    beforeAll(() => {
        const config = loadConfig();
        const initialized = initDb({ config });
        db = initialized.db;
    });
    afterAll(async () => {
        await closeDb();
    });
    it('bumps config_version and appends audit log in withConfigTransaction', async () => {
        const initialVersion = await settingsRepo.getConfigVersion(db);
        const { result, newVersion } = await withConfigTransaction(db, {
            action: 'integration_test_action',
            actor: 'test-runner',
            targetType: 'setting',
            targetId: 'test-key',
            details: { note: 'test details' },
        }, async (tx) => {
            await settingsRepo.set(tx, 'test_setting_key', { val: '123' });
            return 'success';
        });
        expect(result).toBe('success');
        expect(newVersion).toBe(initialVersion + 1);
        const verifiedVersion = await settingsRepo.getConfigVersion(db);
        expect(verifiedVersion).toBe(newVersion);
    });
    it('leaves config_version unchanged when transaction rolls back (Rule R-33)', async () => {
        const versionBefore = await settingsRepo.getConfigVersion(db);
        await expect(withConfigTransaction(db, {
            action: 'failing_action',
            actor: 'test-runner',
            targetType: 'test',
        }, async () => {
            throw new Error('Simulated transaction failure');
        })).rejects.toThrow('Simulated transaction failure');
        const versionAfter = await settingsRepo.getConfigVersion(db);
        expect(versionAfter).toBe(versionBefore);
    });
    it('loads real snapshot from database with SnapshotManager', async () => {
        const config = loadConfig();
        const manager = new SnapshotManager({ db, config });
        const snapshot = await manager.refresh();
        expect(snapshot).toBeDefined();
        expect(snapshot.version).toBeGreaterThan(0);
        expect(snapshot.accounts.size).toBeGreaterThan(0);
        expect(snapshot.models.size).toBeGreaterThan(0);
        expect(snapshot.apiKeys.size).toBeGreaterThan(0);
        // Verify Secret wrapper
        const firstAccount = Array.from(snapshot.accounts.values())[0];
        expect(firstAccount.credentials.toString()).toBe('[redacted]');
        expect(firstAccount.credentials.unwrap().length).toBeGreaterThan(0);
    });
});
//# sourceMappingURL=db-integration.test.js.map