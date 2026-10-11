/**
 * Key Rate Limiter with Unit Charges (§6.5, Task 11.5).
 * Charges planned upstream calls (units) to the per-key bucket to defend against
 * cost-amplification attacks from multi-step combos or fan-outs.
 */

export interface KeyBucket {
  tokens: number;
  lastRefillAt: number;
}

export interface RateLimitConsumptionResult {
  allowed: boolean;
  remaining: number;
  limit: number;
  resetInSeconds: number;
}

export class KeyRateLimiter {
  private buckets = new Map<string, KeyBucket>();
  private maxUnits: number;
  private readonly windowMs: number;

  constructor(opts?: { maxUnits?: number; windowMs?: number }) {
    const envUnits = process.env['KEY_RATE_LIMIT_MAX_UNITS']
      ? parseInt(process.env['KEY_RATE_LIMIT_MAX_UNITS'], 10)
      : undefined;
    this.maxUnits = opts?.maxUnits ?? envUnits ?? 120; // 120 units per minute default
    this.windowMs = opts?.windowMs ?? 60_000;
  }

  public setMaxUnits(units: number): void {
    this.maxUnits = units;
  }

  /**
   * Check and consume units for an API key.
   * Single model requests consume 1 unit.
   * Combo requests consume worst-case planned upstream calls (Rule R-36, max 8).
   */
  public consume(keyId: string, units: number, now = Date.now()): RateLimitConsumptionResult {
    const requested = Math.max(1, units);
    let bucket = this.buckets.get(keyId);

    if (!bucket) {
      bucket = {
        tokens: this.maxUnits,
        lastRefillAt: now,
      };
      this.buckets.set(keyId, bucket);
    } else {
      // Refill tokens proportionally to elapsed time
      const elapsed = Math.max(0, now - bucket.lastRefillAt);
      if (elapsed >= this.windowMs) {
        bucket.tokens = this.maxUnits;
        bucket.lastRefillAt = now;
      } else {
        const refillRate = this.maxUnits / this.windowMs;
        const refilled = elapsed * refillRate;
        if (refilled >= 1) {
          bucket.tokens = Math.min(this.maxUnits, bucket.tokens + Math.floor(refilled));
          bucket.lastRefillAt = now;
        }
      }
    }

    const resetInSeconds = Math.max(
      1,
      Math.ceil((bucket.lastRefillAt + this.windowMs - now) / 1000),
    );

    if (bucket.tokens < requested) {
      return {
        allowed: false,
        remaining: Math.floor(bucket.tokens),
        limit: this.maxUnits,
        resetInSeconds,
      };
    }

    bucket.tokens -= requested;

    return {
      allowed: true,
      remaining: Math.floor(bucket.tokens),
      limit: this.maxUnits,
      resetInSeconds,
    };
  }

  public reset(keyId?: string): void {
    if (keyId) {
      this.buckets.delete(keyId);
    } else {
      this.buckets.clear();
    }
  }
}

export const defaultKeyRateLimiter = new KeyRateLimiter();
