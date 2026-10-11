import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@manifold/shared';
import { GatewayError } from '../src/middleware/gateway-error.js';
import { InFlightRegistry } from '../src/services/in-flight-registry.js';
import { generateGatewayKey, verifyKeySecret } from '../src/services/key-service.js';
/**
 * Key admission validator simulating the inference path middleware (§6.9).
 */
function authenticateAndAdmitKey(secret, keyRecord, inFlightRegistry, controller) {
    if (!keyRecord) {
        throw new GatewayError({
            code: ErrorCode.INVALID_API_KEY,
            message: 'API key not found',
        });
    }
    // 1. Verify hash
    if (!verifyKeySecret(secret, keyRecord.keyHash)) {
        throw new GatewayError({
            code: ErrorCode.INVALID_API_KEY,
            message: 'Invalid API key secret',
        });
    }
    // 2. Check revoked
    if (keyRecord.revokedAt) {
        throw new GatewayError({
            code: ErrorCode.KEY_REVOKED,
            message: 'API key has been revoked',
        });
    }
    // 3. Check expired
    if (keyRecord.expiresAt && keyRecord.expiresAt.getTime() <= Date.now()) {
        throw new GatewayError({
            code: ErrorCode.KEY_EXPIRED,
            message: 'API key has expired',
        });
    }
    // 4. Register in-flight controller
    const unregister = inFlightRegistry.register(keyRecord.id, controller);
    // 5. §6.9 Race safety: re-check revoked flag immediately after registration
    if (keyRecord.revokedAt) {
        unregister();
        controller.abort('Gateway key revoked');
        throw new GatewayError({
            code: ErrorCode.KEY_REVOKED,
            message: 'API key has been revoked',
        });
    }
    return unregister;
}
describe('Revocation Suite (§6.9 & Rule R-32)', () => {
    it('aborts all concurrent in-flight requests when a key is revoked', () => {
        const registry = new InFlightRegistry();
        const key = generateGatewayKey('dev', 'client-a');
        const record = {
            id: key.id,
            label: key.label,
            keyHash: key.keyHash,
            scope: null,
            expiresAt: null,
            revokedAt: null,
        };
        // Simulate 3 concurrent active streams
        const ctrl1 = new AbortController();
        const ctrl2 = new AbortController();
        const ctrl3 = new AbortController();
        const secret = key.rawKey.split('_').slice(3).join('_');
        authenticateAndAdmitKey(secret, record, registry, ctrl1);
        authenticateAndAdmitKey(secret, record, registry, ctrl2);
        authenticateAndAdmitKey(secret, record, registry, ctrl3);
        expect(registry.getCount(key.id)).toBe(3);
        expect(ctrl1.signal.aborted).toBe(false);
        // Revocation action
        record.revokedAt = new Date();
        const abortedCount = registry.abortAll(key.id, 'Gateway key revoked by admin');
        expect(abortedCount).toBe(3);
        expect(ctrl1.signal.aborted).toBe(true);
        expect(ctrl2.signal.aborted).toBe(true);
        expect(ctrl3.signal.aborted).toBe(true);
        expect(registry.getCount(key.id)).toBe(0);
        // Subsequent requests immediately rejected
        const newCtrl = new AbortController();
        expect(() => authenticateAndAdmitKey(secret, record, registry, newCtrl)).toThrowError(GatewayError);
    });
    it('rotation while old key is in use: old works until expires_at, new works immediately', () => {
        const registry = new InFlightRegistry();
        // 1. Old key
        const oldKey = generateGatewayKey('dev', 'rotation-client');
        const oldSecret = oldKey.rawKey.split('_').slice(3).join('_');
        const oldRecord = {
            id: oldKey.id,
            label: oldKey.label,
            keyHash: oldKey.keyHash,
            scope: null,
            expiresAt: null,
            revokedAt: null,
        };
        // 2. Rotate with 24 hour grace period
        const gracePeriodMs = 24 * 60 * 60 * 1000;
        oldRecord.expiresAt = new Date(Date.now() + gracePeriodMs);
        const newKey = generateGatewayKey('dev', 'rotation-client-new');
        const newSecret = newKey.rawKey.split('_').slice(3).join('_');
        const newRecord = {
            id: newKey.id,
            label: newKey.label,
            keyHash: newKey.keyHash,
            scope: null,
            expiresAt: null,
            revokedAt: null,
        };
        // Both should work right now
        const unregOld = authenticateAndAdmitKey(oldSecret, oldRecord, registry, new AbortController());
        const unregNew = authenticateAndAdmitKey(newSecret, newRecord, registry, new AbortController());
        unregOld();
        unregNew();
        // Fast-forward past grace period: old expires
        oldRecord.expiresAt = new Date(Date.now() - 1000);
        expect(() => authenticateAndAdmitKey(oldSecret, oldRecord, registry, new AbortController())).toThrowError(/expired/);
        // New key continues working
        const unregNew2 = authenticateAndAdmitKey(newSecret, newRecord, registry, new AbortController());
        unregNew2();
    });
    it('enforces exact expiry boundary', () => {
        const registry = new InFlightRegistry();
        const key = generateGatewayKey('dev', 'expiry-client');
        const secret = key.rawKey.split('_').slice(3).join('_');
        // Future expiry -> succeeds
        const futureRecord = {
            id: key.id,
            label: key.label,
            keyHash: key.keyHash,
            scope: null,
            expiresAt: new Date(Date.now() + 5000),
            revokedAt: null,
        };
        const unreg = authenticateAndAdmitKey(secret, futureRecord, registry, new AbortController());
        unreg();
        // Past expiry -> throws KEY_EXPIRED
        const pastRecord = {
            ...futureRecord,
            expiresAt: new Date(Date.now() - 1),
        };
        try {
            authenticateAndAdmitKey(secret, pastRecord, registry, new AbortController());
            expect.fail('Should have thrown');
        }
        catch (err) {
            const gErr = err;
            expect(gErr.code).toBe(ErrorCode.KEY_EXPIRED);
        }
    });
    it('race stress test: concurrent admissions during revocation', async () => {
        const registry = new InFlightRegistry();
        const key = generateGatewayKey('dev', 'stress-client');
        const secret = key.rawKey.split('_').slice(3).join('_');
        const record = {
            id: key.id,
            label: key.label,
            keyHash: key.keyHash,
            scope: null,
            expiresAt: null,
            revokedAt: null,
        };
        let admitted = 0;
        let rejected = 0;
        const controllers = [];
        // Fire 500 concurrent requests while revoking mid-way
        const promises = Array.from({ length: 500 }).map(async (_, idx) => {
            const ctrl = new AbortController();
            controllers.push(ctrl);
            // Trigger revoke at iteration 250
            if (idx === 250) {
                record.revokedAt = new Date();
                registry.abortAll(key.id, 'Revoked');
            }
            try {
                const unreg = authenticateAndAdmitKey(secret, record, registry, ctrl);
                admitted++;
                // Keep in flight briefly
                await new Promise((r) => setTimeout(r, 10));
                unreg();
            }
            catch {
                rejected++;
            }
        });
        await Promise.all(promises);
        // After revocation is complete, any controller that was admitted before revoke
        // MUST have been aborted or finished, and total count must be 500
        expect(admitted + rejected).toBe(500);
        expect(rejected).toBeGreaterThanOrEqual(250);
        // Zero requests remaining in registry
        expect(registry.getCount(key.id)).toBe(0);
    });
});
//# sourceMappingURL=revocation-suite.test.js.map