import { describe, expect, it } from 'vitest';
import { InFlightRegistry } from '../src/services/in-flight-registry.js';
describe('InFlightRegistry', () => {
    it('registers and unregisters controllers cleanly', () => {
        const registry = new InFlightRegistry();
        const ctrl1 = new AbortController();
        const ctrl2 = new AbortController();
        const unreg1 = registry.register('key-1', ctrl1);
        const unreg2 = registry.register('key-1', ctrl2);
        expect(registry.getCount('key-1')).toBe(2);
        expect(registry.getTotalCount()).toBe(2);
        unreg1();
        expect(registry.getCount('key-1')).toBe(1);
        expect(registry.getTotalCount()).toBe(1);
        unreg2();
        expect(registry.getCount('key-1')).toBe(0);
        expect(registry.getTotalCount()).toBe(0);
    });
    it('aborts all registered controllers for a given key', () => {
        const registry = new InFlightRegistry();
        const ctrl1 = new AbortController();
        const ctrl2 = new AbortController();
        const ctrlOther = new AbortController();
        registry.register('key-revoked', ctrl1);
        registry.register('key-revoked', ctrl2);
        registry.register('key-safe', ctrlOther);
        expect(ctrl1.signal.aborted).toBe(false);
        expect(ctrl2.signal.aborted).toBe(false);
        expect(ctrlOther.signal.aborted).toBe(false);
        const abortedCount = registry.abortAll('key-revoked', 'Key was revoked by admin');
        expect(abortedCount).toBe(2);
        expect(ctrl1.signal.aborted).toBe(true);
        expect(ctrl1.signal.reason).toBe('Key was revoked by admin');
        expect(ctrl2.signal.aborted).toBe(true);
        expect(ctrl2.signal.reason).toBe('Key was revoked by admin');
        expect(ctrlOther.signal.aborted).toBe(false);
        expect(registry.getCount('key-revoked')).toBe(0);
        expect(registry.getCount('key-safe')).toBe(1);
    });
    it('handles idempotent unregister calls without errors', () => {
        const registry = new InFlightRegistry();
        const ctrl = new AbortController();
        const unreg = registry.register('key-1', ctrl);
        unreg();
        unreg();
        expect(registry.getCount('key-1')).toBe(0);
    });
});
//# sourceMappingURL=in-flight-registry.test.js.map