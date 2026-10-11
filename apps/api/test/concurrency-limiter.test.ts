import { describe, expect, it } from 'vitest';
import { ConcurrencyLimiter } from '../src/services/concurrency-limiter.js';
import { GatewayError } from '../src/middleware/gateway-error.js';

describe('ConcurrencyLimiter (Task 3.5 & Rule R-3)', () => {
  it('allows acquisitions up to maxSlots (32)', () => {
    const limiter = new ConcurrencyLimiter(32);
    const releasers: Array<() => void> = [];

    for (let i = 0; i < 32; i++) {
      releasers.push(limiter.acquire());
      expect(limiter.getActiveSlots()).toBe(i + 1);
    }

    // 33rd request exceeds limit -> 429 overloaded
    expect(() => limiter.acquire()).toThrowError(GatewayError);
    try {
      limiter.acquire();
    } catch (err) {
      const gErr = err as GatewayError;
      expect(gErr.status).toBe(429);
      expect(gErr.code).toBe('overloaded');
      expect(gErr.retryAfter).toBe(1);
    }

    // Releasing one slot permits new acquisition
    const firstRelease = releasers.pop()!;
    firstRelease();
    expect(limiter.getActiveSlots()).toBe(31);

    const newRelease = limiter.acquire();
    expect(limiter.getActiveSlots()).toBe(32);

    // Idempotent release
    firstRelease();
    expect(limiter.getActiveSlots()).toBe(32);

    newRelease();
    expect(limiter.getActiveSlots()).toBe(31);

    // Clean up
    for (const r of releasers) {
      r();
    }
    expect(limiter.getActiveSlots()).toBe(0);
  });
});
