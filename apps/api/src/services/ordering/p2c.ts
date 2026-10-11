import { defaultAccountInFlightRegistry } from '../in-flight-registry.js';
import type { RouteCandidate } from '../planner-types.js';
import { systemRng } from '../rng.js';
import type { OrderingStrategy, StrategyContext } from './types.js';

/**
 * Power of Two Choices (P2C) load-balancing strategy (Task 10.3).
 * Samples two distinct candidates using an injectable RNG.
 * Selects the one with lower active in-flight count.
 * Breaks ties deterministically.
 */
export class P2cOrderingStrategy implements OrderingStrategy {
  readonly name = 'p2c';

  orderCandidates(
    candidates: RouteCandidate[],
    context: StrategyContext,
  ): RouteCandidate[] {
    if (candidates.length <= 1) {
      return [...candidates];
    }

    const registry = context.accountInFlight ?? defaultAccountInFlightRegistry;
    const rng = context.rng ?? systemRng;

    if (candidates.length === 2) {
      const c0 = candidates[0];
      const c1 = candidates[1];
      if (c0 && c1) {
        const count0 = registry.getCount(c0.account.id);
        const count1 = registry.getCount(c1.account.id);
        if (count1 < count0) {
          return [c1, c0];
        }
        return [c0, c1];
      }
      return [...candidates];
    }

    // Pick two distinct indices i and j
    const n = candidates.length;
    const i = Math.floor(rng.random() * n);
    const jCandidate = Math.floor(rng.random() * (n - 1));
    const j = jCandidate >= i ? jCandidate + 1 : jCandidate;

    const candI = candidates[i];
    const candJ = candidates[j];
    if (!candI || !candJ) {
      return [...candidates];
    }

    const countI = registry.getCount(candI.account.id);
    const countJ = registry.getCount(candJ.account.id);

    let winnerIdx: number;
    let runnerUpIdx: number;

    if (countI < countJ) {
      winnerIdx = i;
      runnerUpIdx = j;
    } else if (countJ < countI) {
      winnerIdx = j;
      runnerUpIdx = i;
    } else {
      // Deterministic tie-breaker
      winnerIdx = Math.min(i, j);
      runnerUpIdx = Math.max(i, j);
    }

    const winner = candidates[winnerIdx];
    const runnerUp = candidates[runnerUpIdx];
    if (!winner || !runnerUp) {
      return [...candidates];
    }

    // Remaining candidates sorted by in-flight count ascending
    const remaining = candidates
      .filter((_, idx) => idx !== winnerIdx && idx !== runnerUpIdx)
      .map((c, idx) => ({
        candidate: c,
        count: registry.getCount(c.account.id),
        originalIndex: idx,
      }))
      .sort((a, b) => {
        if (a.count !== b.count) return a.count - b.count;
        return a.originalIndex - b.originalIndex;
      })
      .map((m) => m.candidate);

    return [winner, runnerUp, ...remaining];
  }
}

export const p2cOrderingStrategy = new P2cOrderingStrategy();
