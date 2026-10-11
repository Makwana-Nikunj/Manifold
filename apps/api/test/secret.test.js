import util from 'node:util';
import { describe, expect, it } from 'vitest';
import { Secret } from '@manifold/shared';
describe('Secret wrapper', () => {
    it('unwraps the original plaintext value', () => {
        const raw = 'super-secret-token-123';
        const secret = Secret.from(raw);
        expect(secret.unwrap()).toBe(raw);
    });
    it('redacts value in toString()', () => {
        const secret = Secret.from('sk-ant-api03-abcdef');
        expect(secret.toString()).toBe('[redacted]');
        expect(`${secret}`).toBe('[redacted]');
    });
    it('redacts value in JSON serialization', () => {
        const secret = Secret.from('my-api-key');
        const obj = { key: secret, label: 'test' };
        const serialized = JSON.stringify(obj);
        expect(serialized).toBe('{"key":"[redacted]","label":"test"}');
        expect(JSON.parse(serialized)).toEqual({ key: '[redacted]', label: 'test' });
    });
    it('redacts value in util.inspect', () => {
        const secret = Secret.from('sk-proj-xyz');
        const inspected = util.inspect(secret);
        expect(inspected).toBe('[redacted]');
        expect(inspected).not.toContain('sk-proj-xyz');
    });
    it('throws on non-string input', () => {
        // @ts-expect-error test non-string input
        expect(() => Secret.from(12345)).toThrow(TypeError);
    });
});
//# sourceMappingURL=secret.test.js.map