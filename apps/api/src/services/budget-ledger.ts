import { ErrorCode } from '@manifold/shared';
import type { ComboBudgetConfig } from '@manifold/shared';

export interface BudgetReservationRequest {
  estimatedCost: number | null;
  estimatedTokens: number;
  candidateKey?: string;
}

export interface BudgetReservation {
  id: string;
  comboId: string;
  estimatedCost: number | null;
  estimatedTokens: number;
  flagged: boolean;
  reservedAt: number;
}

export interface ReservationSuccess {
  ok: true;
  reservations: BudgetReservation[];
}

export interface ReservationFailure {
  ok: false;
  code: ErrorCode;
  status: number;
  message: string;
  retryAfter?: number;
}

export type ReservationResult = ReservationSuccess | ReservationFailure;

export interface ComboWindowState {
  windowStart: number;
  windowSeconds: number;
  spentCost: number;
  reservedCost: number;
  spentTokens: number;
  reservedTokens: number;
}

/**
 * In-memory BudgetLedger (§6.5, §6.6, Task 11.2).
 * Enforces per-request and windowed budgets before spend.
 * Supports atomic fan-out reservations, commit/release lifecycle,
 * and restart hydration.
 */
export class BudgetLedger {
  // comboId -> window state
  private windows = new Map<string, ComboWindowState>();
  // reservationId -> reservation
  private activeReservations = new Map<string, BudgetReservation>();
  private nextReservationId = 1;

  public getWindowState(comboId: string): ComboWindowState | undefined {
    return this.windows.get(comboId);
  }

  public getActiveReservation(reservationId: string): BudgetReservation | undefined {
    return this.activeReservations.get(reservationId);
  }

  public getActiveReservationsCount(): number {
    return this.activeReservations.size;
  }

  /**
   * Hydrates window state from database aggregates on boot (§6.5, Task 11.3).
   */
  public hydrate(
    comboId: string,
    initial: {
      spentCost: number;
      spentTokens: number;
      oldestTs?: Date | null;
      windowSeconds?: number;
    },
    now = Date.now(),
  ): void {
    const windowSec = initial.windowSeconds ?? 3600;
    const windowStart = initial.oldestTs ? initial.oldestTs.getTime() : now;

    this.windows.set(comboId, {
      windowStart,
      windowSeconds: windowSec,
      spentCost: Math.max(0, initial.spentCost),
      reservedCost: 0,
      spentTokens: Math.max(0, initial.spentTokens),
      reservedTokens: 0,
    });
  }

  /**
   * Atomically reserve budget for one or more candidates before execution (§6.6).
   */
  public reserve(
    comboId: string,
    budget: ComboBudgetConfig | null | undefined,
    items: BudgetReservationRequest[],
    now = Date.now(),
  ): ReservationResult {
    // If no budget is set on combo, everything is permitted with dummy reservations
    if (!budget || (!budget.max_cost_per_request && !budget.max_tokens_per_request && !budget.max_cost_per_window && !budget.max_tokens_per_window)) {
      const reservations: BudgetReservation[] = items.map((item) => ({
        id: `res-${this.nextReservationId++}`,
        comboId,
        estimatedCost: item.estimatedCost,
        estimatedTokens: item.estimatedTokens,
        flagged: false,
        reservedAt: now,
      }));
      for (const r of reservations) {
        this.activeReservations.set(r.id, r);
      }
      return { ok: true, reservations };
    }

    const onUnknownPrice = budget.on_unknown_price ?? 'block';
    const windowSec = budget.window_seconds ?? 3600;

    // Retrieve or initialize window state
    let win = this.windows.get(comboId);
    if (!win) {
      win = {
        windowStart: now,
        windowSeconds: windowSec,
        spentCost: 0,
        reservedCost: 0,
        spentTokens: 0,
        reservedTokens: 0,
      };
      this.windows.set(comboId, win);
    } else {
      // Check window expiration and slide/reset
      const elapsedMs = now - win.windowStart;
      if (elapsedMs >= win.windowSeconds * 1000) {
        win.windowStart = now;
        win.spentCost = 0;
        win.spentTokens = 0;
      }
    }

    // 1. Check unknown price policy
    const hasCurrencyBudget = !!(budget.max_cost_per_request || budget.max_cost_per_window);
    let anyItemFlagged = false;

    if (hasCurrencyBudget) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item) continue;
        if (item.estimatedCost == null) {
          if (onUnknownPrice === 'block') {
            return {
              ok: false,
              code: ErrorCode.UNKNOWN_PRICE_BLOCKED,
              status: 400,
              message: `Step price is unknown and combo budget policy blocks unpriced requests (candidate ${item.candidateKey ?? `#${i + 1}`}).`,
            };
          } else {
            // allow_and_flag: proceeds, flagged, excluded from currency totals
            anyItemFlagged = true;
          }
        }
      }
    }

    // 2. Check per-request limits
    let totalBatchCost = 0;
    let totalBatchTokens = 0;

    for (const item of items) {
      if (item.estimatedCost != null) {
        totalBatchCost += item.estimatedCost;
      }
      totalBatchTokens += item.estimatedTokens;
    }

    if (budget.max_cost_per_request != null && !anyItemFlagged) {
      if (totalBatchCost > budget.max_cost_per_request) {
        return {
          ok: false,
          code: ErrorCode.REQUEST_EXCEEDS_BUDGET,
          status: 400,
          message: `Estimated cost ($${totalBatchCost.toFixed(4)}) exceeds per-request budget limit ($${budget.max_cost_per_request.toFixed(4)}).`,
        };
      }
    }

    if (budget.max_tokens_per_request != null) {
      if (totalBatchTokens > budget.max_tokens_per_request) {
        return {
          ok: false,
          code: ErrorCode.REQUEST_EXCEEDS_BUDGET,
          status: 400,
          message: `Estimated tokens (${totalBatchTokens}) exceed per-request token budget limit (${budget.max_tokens_per_request}).`,
        };
      }
    }

    // 3. Check windowed limits
    const remainingWindowSec = Math.max(
      1,
      Math.ceil((win.windowStart + win.windowSeconds * 1000 - now) / 1000),
    );

    if (budget.max_cost_per_window != null && !anyItemFlagged) {
      const prospectiveCost = win.spentCost + win.reservedCost + totalBatchCost;
      if (prospectiveCost > budget.max_cost_per_window) {
        return {
          ok: false,
          code: ErrorCode.BUDGET_EXCEEDED,
          status: 429,
          retryAfter: remainingWindowSec,
          message: `Window cost limit ($${budget.max_cost_per_window.toFixed(4)}) exceeded. Current spent+reserved: $${(win.spentCost + win.reservedCost).toFixed(4)}.`,
        };
      }
    }

    if (budget.max_tokens_per_window != null) {
      const prospectiveTokens = win.spentTokens + win.reservedTokens + totalBatchTokens;
      if (prospectiveTokens > budget.max_tokens_per_window) {
        return {
          ok: false,
          code: ErrorCode.BUDGET_EXCEEDED,
          status: 429,
          retryAfter: remainingWindowSec,
          message: `Window token limit (${budget.max_tokens_per_window}) exceeded. Current spent+reserved: ${win.spentTokens + win.reservedTokens}.`,
        };
      }
    }

    // 4. Atomically commit reservation
    const reservations: BudgetReservation[] = items.map((item) => ({
      id: `res-${this.nextReservationId++}`,
      comboId,
      estimatedCost: item.estimatedCost,
      estimatedTokens: item.estimatedTokens,
      flagged: anyItemFlagged || item.estimatedCost == null,
      reservedAt: now,
    }));

    for (const r of reservations) {
      this.activeReservations.set(r.id, r);
    }

    if (!anyItemFlagged) {
      win.reservedCost += totalBatchCost;
    }
    win.reservedTokens += totalBatchTokens;

    return {
      ok: true,
      reservations,
    };
  }

  /**
   * Commits actual usage, replacing the reservation (§6.6).
   * If actual cost is unknown, the reservation remains as the charge and is marked as an estimate.
   */
  public commit(
    reservationId: string,
    usage: {
      actualCost: number | null;
      actualTokens?: number | null;
    },
  ): {
    chargedCost: number | null;
    costBasis: 'actual' | 'estimate' | 'unknown';
  } {
    const reservation = this.activeReservations.get(reservationId);
    if (!reservation) {
      return { chargedCost: null, costBasis: 'unknown' };
    }

    this.activeReservations.delete(reservationId);
    const win = this.windows.get(reservation.comboId);

    // Unreserve previously reserved cost & tokens
    if (win) {
      if (!reservation.flagged && reservation.estimatedCost != null) {
        win.reservedCost = Math.max(0, win.reservedCost - reservation.estimatedCost);
      }
      win.reservedTokens = Math.max(0, win.reservedTokens - reservation.estimatedTokens);
    }

    // Calculate charge
    let chargedCost: number | null = null;
    let costBasis: 'actual' | 'estimate' | 'unknown' = 'unknown';

    if (reservation.flagged) {
      // Flagged unpriced request: excluded from currency totals
      chargedCost = null;
      costBasis = 'unknown';
    } else if (usage.actualCost != null) {
      chargedCost = usage.actualCost;
      costBasis = 'actual';
      if (win) {
        win.spentCost += usage.actualCost;
      }
    } else if (reservation.estimatedCost != null) {
      // Per §6.6: "If actual cost is unknown, the reservation stays as the charge and is marked as an estimate."
      chargedCost = reservation.estimatedCost;
      costBasis = 'estimate';
      if (win) {
        win.spentCost += reservation.estimatedCost;
      }
    }

    // Charge tokens
    const tokensToCharge = usage.actualTokens ?? reservation.estimatedTokens;
    if (win && tokensToCharge > 0) {
      win.spentTokens += tokensToCharge;
    }

    return { chargedCost, costBasis };
  }

  /**
   * Releases an in-flight reservation without spend (§6.6).
   * Called on abort, client disconnect, or candidate failure before output.
   */
  public release(reservationId: string): void {
    const reservation = this.activeReservations.get(reservationId);
    if (!reservation) return;

    this.activeReservations.delete(reservationId);
    const win = this.windows.get(reservation.comboId);

    if (win) {
      if (!reservation.flagged && reservation.estimatedCost != null) {
        win.reservedCost = Math.max(0, win.reservedCost - reservation.estimatedCost);
      }
      win.reservedTokens = Math.max(0, win.reservedTokens - reservation.estimatedTokens);
    }
  }

  /**
   * Resets all ledger state (useful for tests).
   */
  public reset(): void {
    this.windows.clear();
    this.activeReservations.clear();
    this.nextReservationId = 1;
  }
}

export const defaultBudgetLedger = new BudgetLedger();
