import { describe, expect, it, beforeEach } from 'vitest';
import { BudgetLedger } from '../../src/services/budget-ledger.js';
import { calculateActualCost, calculatePreFlightEstimate } from '../../src/services/cost-calculator.js';
import { KeyRateLimiter } from '../../src/services/rate-limiter.js';
import { hydrateBudgetLedger } from '../../src/services/budget-hydration.js';
import { ErrorCode } from '@manifold/shared';

describe('Phase 11: Pricing, Budgets, and Cost Tracking', () => {
  let ledger: BudgetLedger;

  beforeEach(() => {
    ledger = new BudgetLedger();
  });

  describe('Task 11.1: Cost Calculator (no invented costs)', () => {
    it('returns unknown (null) when model prices are missing (Rule: never fabricate)', () => {
      const res = calculateActualCost(null, 1000, 500);
      expect(res.amount).toBeNull();
      expect(res.basis).toBe('unknown');

      const res2 = calculateActualCost({ priceInputPerMtok: null, priceOutputPerMtok: 10 }, 1000, 500);
      expect(res2.amount).toBeNull();
      expect(res2.basis).toBe('unknown');
    });

    it('calculates known free models as exactly 0.00 with actual/estimate basis', () => {
      const res = calculateActualCost(
        { priceInputPerMtok: 0, priceOutputPerMtok: 0, priceCurrency: 'USD' },
        5000,
        2000,
      );
      expect(res.amount).toBe(0);
      expect(res.basis).toBe('actual');

      const preflight = calculatePreFlightEstimate(
        { priceInputPerMtok: 0, priceOutputPerMtok: 0, maxOutputTokens: 4096 },
        1000,
        null,
      );
      expect(preflight.amount).toBe(0);
      expect(preflight.basis).toBe('estimate');
    });

    it('calculates exact actual cost given known input and output prices', () => {
      // Input: $2.50 / Mtok (0.0000025 / tok), Output: $10.00 / Mtok (0.00001 / tok)
      // 100,000 in = $0.25, 20,000 out = $0.20 -> total $0.45
      const res = calculateActualCost(
        { priceInputPerMtok: 2.5, priceOutputPerMtok: 10.0, priceCurrency: 'USD' },
        100_000,
        20_000,
      );
      expect(res.amount).toBe(0.45);
      expect(res.basis).toBe('actual');
      expect(res.currency).toBe('USD');
    });

    it('calculates pre-flight estimate with request max_tokens upper bound', () => {
      // 10,000 in @ $3.00/Mtok = $0.03
      // request max_tokens: 1,000 @ $15.00/Mtok = $0.015
      // total = $0.045
      const est = calculatePreFlightEstimate(
        { priceInputPerMtok: 3.0, priceOutputPerMtok: 15.0, maxOutputTokens: 8192 },
        10_000,
        1_000, // request override
      );
      expect(est.amount).toBe(0.045);
      expect(est.basis).toBe('estimate');
    });
  });

  describe('Task 11.2 & 11.4: BudgetLedger Enforcement', () => {
    it('blocks request before spend when per-request cost limit is exceeded', () => {
      const budget = {
        max_cost_per_request: 0.05, // $0.05 max
        on_unknown_price: 'block' as const,
      };

      // Request estimated at $0.10
      const res = ledger.reserve('combo1', budget, [
        { estimatedCost: 0.1, estimatedTokens: 1000 },
      ]);

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe(ErrorCode.REQUEST_EXCEEDS_BUDGET);
        expect(res.status).toBe(400);
      }
      expect(ledger.getActiveReservationsCount()).toBe(0);
    });

    it('blocks request and returns Retry-After when window limit is exceeded', () => {
      const budget = {
        max_cost_per_window: 1.0, // $1.00 per window
        window_seconds: 3600,
        on_unknown_price: 'block' as const,
      };

      const now = 1000000;
      // Req 1: spends $0.80
      const r1 = ledger.reserve('combo-win', budget, [{ estimatedCost: 0.8, estimatedTokens: 500 }], now);
      expect(r1.ok).toBe(true);
      if (r1.ok) {
        ledger.commit(r1.reservations[0]!.id, { actualCost: 0.8 });
      }

      // Req 2: requests $0.30 -> prospective $0.80 + $0.30 = $1.10 > $1.00
      const r2 = ledger.reserve('combo-win', budget, [{ estimatedCost: 0.3, estimatedTokens: 500 }], now + 60000);
      expect(r2.ok).toBe(false);
      if (!r2.ok) {
        expect(r2.code).toBe(ErrorCode.BUDGET_EXCEEDED);
        expect(r2.status).toBe(429);
        expect(r2.retryAfter).toBeGreaterThan(0);
      }
    });

    it('rejects unpriced targets under on_unknown_price = block', () => {
      const budget = {
        max_cost_per_request: 1.0,
        on_unknown_price: 'block' as const,
      };

      const res = ledger.reserve('unpriced-combo', budget, [
        { estimatedCost: null, estimatedTokens: 500, candidateKey: 'custom/unknown-model' },
      ]);

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe(ErrorCode.UNKNOWN_PRICE_BLOCKED);
        expect(res.status).toBe(400);
        expect(res.message).toContain('unknown-model');
      }
    });

    it('allows and flags unpriced targets under on_unknown_price = allow_and_flag and excludes them from currency totals', () => {
      const budget = {
        max_cost_per_window: 10.0,
        on_unknown_price: 'allow_and_flag' as const,
      };

      const res = ledger.reserve('flagged-combo', budget, [
        { estimatedCost: null, estimatedTokens: 1000 },
      ]);

      expect(res.ok).toBe(true);
      if (res.ok) {
        const r = res.reservations[0]!;
        expect(r.flagged).toBe(true);

        // Commit unpriced call
        const commitRes = ledger.commit(r.id, { actualCost: null, actualTokens: 1000 });
        expect(commitRes.chargedCost).toBeNull();
        expect(commitRes.costBasis).toBe('unknown');

        // Window spent cost must remain 0
        const win = ledger.getWindowState('flagged-combo');
        expect(win?.spentCost).toBe(0);
        // But tokens are counted!
        expect(win?.spentTokens).toBe(1000);
      }
    });

    it('releases reservation on abort without incrementing spent totals', () => {
      const budget = {
        max_cost_per_window: 1.0,
      };

      const res = ledger.reserve('abort-test', budget, [{ estimatedCost: 0.5, estimatedTokens: 500 }]);
      expect(res.ok).toBe(true);
      if (res.ok) {
        const winBefore = ledger.getWindowState('abort-test');
        expect(winBefore?.reservedCost).toBe(0.5);

        // Client aborts
        ledger.release(res.reservations[0]!.id);

        const winAfter = ledger.getWindowState('abort-test');
        expect(winAfter?.reservedCost).toBe(0);
        expect(winAfter?.spentCost).toBe(0);
        expect(ledger.getActiveReservationsCount()).toBe(0);
      }
    });

    it('enforces token budgets without requiring pricing', () => {
      const budget = {
        max_tokens_per_request: 4000,
        max_tokens_per_window: 5000,
      };

      // Req 1: 1500 tokens (allowed)
      const r1 = ledger.reserve('token-combo', budget, [{ estimatedCost: null, estimatedTokens: 1500 }]);
      expect(r1.ok).toBe(true);
      if (r1.ok) {
        ledger.commit(r1.reservations[0]!.id, { actualCost: null, actualTokens: 1500 });
      }

      // Req 2: 4500 tokens (exceeds per-request limit of 4000)
      const r2 = ledger.reserve('token-combo', budget, [{ estimatedCost: null, estimatedTokens: 4500 }]);
      expect(r2.ok).toBe(false);
      if (!r2.ok) {
        expect(r2.code).toBe(ErrorCode.REQUEST_EXCEEDS_BUDGET);
      }

      // Req 3: 3800 tokens (under per-request limit of 4000, but 1500 + 3800 = 5300 > 5000 window limit!)
      const r3 = ledger.reserve('token-combo', budget, [{ estimatedCost: null, estimatedTokens: 3800 }]);
      expect(r3.ok).toBe(false);
      if (!r3.ok) {
        expect(r3.code).toBe(ErrorCode.BUDGET_EXCEEDED);
        expect(r3.status).toBe(429);
      }
    });

    it('atomic fan-out reservations never overshoot under concurrency (race test)', async () => {
      const budget = {
        max_cost_per_window: 1.0,
      };

      // 10 concurrent requests each wanting $0.20
      // Limit is $1.00, so exactly 5 must succeed and 5 must be rejected
      const requests = Array.from({ length: 10 }, () => [
        { estimatedCost: 0.2, estimatedTokens: 100 },
      ]);

      const results = await Promise.all(
        requests.map(async (items) => {
          return ledger.reserve('race-combo', budget, items);
        }),
      );

      const successful = results.filter((r) => r.ok);
      const rejected = results.filter((r) => !r.ok);

      expect(successful.length).toBe(5);
      expect(rejected.length).toBe(5);

      const win = ledger.getWindowState('race-combo');
      expect(win?.reservedCost).toBeCloseTo(1.0, 5);
    });
  });

  describe('Task 11.3: Boot Hydration', () => {
    it('hydrates window state from database aggregates without losing spend on restart', async () => {
      const mockDb = {
        execute: async () => ({
          rows: [
            {
              combo_id: 'combo-hydrated',
              total_cost: '2.45',
              total_tokens: '50000',
              oldest_ts: new Date(Date.now() - 10000).toISOString(),
            },
          ],
        }),
      } as any;

      const { hydratedCount } = await hydrateBudgetLedger(mockDb, ledger);
      expect(hydratedCount).toBe(1);

      const win = ledger.getWindowState('combo-hydrated');
      expect(win?.spentCost).toBe(2.45);
      expect(win?.spentTokens).toBe(50000);

      // Now enforce budget against hydrated window
      const budget = {
        max_cost_per_window: 2.5,
      };

      // Trying to reserve $0.10 when $2.45 is already spent will overshoot $2.50!
      const res = ledger.reserve('combo-hydrated', budget, [{ estimatedCost: 0.1, estimatedTokens: 100 }]);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe(ErrorCode.BUDGET_EXCEEDED);
      }
    });
  });

  describe('Task 11.5: Key Rate Limiter (Planned Upstream Units)', () => {
    it('deducts planned upstream units from key bucket and rejects when units exceed capacity', () => {
      const limiter = new KeyRateLimiter({ maxUnits: 10, windowMs: 60000 });

      // Request 1: 3-way combo (consumes 3 units)
      const r1 = limiter.consume('key1', 3);
      expect(r1.allowed).toBe(true);
      expect(r1.remaining).toBe(7);

      // Request 2: 4-way combo (consumes 4 units)
      const r2 = limiter.consume('key1', 4);
      expect(r2.allowed).toBe(true);
      expect(r2.remaining).toBe(3);

      // Request 3: 4-way combo (needs 4 units, but only 3 remain!)
      const r3 = limiter.consume('key1', 4);
      expect(r3.allowed).toBe(false);
      expect(r3.remaining).toBe(3);
      expect(r3.resetInSeconds).toBeGreaterThan(0);
    });
  });
});
