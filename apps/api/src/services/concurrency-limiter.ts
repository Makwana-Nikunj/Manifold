import { ErrorCode } from '@manifold/shared';
import { GatewayError } from '../middleware/gateway-error.js';

/**
 * Concurrency Limiter (§6.14 & Task 3.5).
 * Enforces a strict upper bound on concurrent outbound provider connections.
 * If all slots are full, returns an immediate 429 with Retry-After: 1.
 *
 * Rule R-3: Release concurrency slots in finally.
 */
export class ConcurrencyLimiter {
  private activeSlots = 0;
  private readonly maxSlots: number;

  constructor(maxSlots = 32) {
    this.maxSlots = maxSlots;
  }

  /**
   * Attempt to acquire an execution slot.
   * Throws 429 overloaded if the capacity is saturated.
   * Returns a release function that MUST be invoked in a finally block.
   */
  public acquire(): () => void {
    if (this.activeSlots >= this.maxSlots) {
      throw new GatewayError({
        code: ErrorCode.OVERLOADED,
        message: 'Gateway upstream capacity exceeded. Please retry shortly.',
        status: 429,
        retryable: true,
        retryAfter: 1,
      });
    }

    this.activeSlots++;
    let released = false;

    return () => {
      if (released) return;
      released = true;
      if (this.activeSlots > 0) {
        this.activeSlots--;
      }
    };
  }

  /**
   * All-or-nothing slot acquisition for parallel fan-outs (§6.4, Task 12.1).
   * Prevents deadlock under contention.
   */
  public acquireGroup(count: number): () => void {
    const needed = Math.max(1, count);
    if (this.activeSlots + needed > this.maxSlots) {
      throw new GatewayError({
        code: ErrorCode.OVERLOADED,
        message: `Gateway upstream capacity exceeded (${needed} slots requested). Please retry shortly.`,
        status: 429,
        retryable: true,
        retryAfter: 1,
      });
    }

    this.activeSlots += needed;
    let released = false;

    return () => {
      if (released) return;
      released = true;
      this.activeSlots = Math.max(0, this.activeSlots - needed);
    };
  }

  public getActiveSlots(): number {
    return this.activeSlots;
  }

  public getMaxSlots(): number {
    return this.maxSlots;
  }
}

export const defaultConcurrencyLimiter = new ConcurrencyLimiter(32);
