import { defaultAccountInFlightRegistry } from '../in-flight-registry.js';
import type { RouteCandidate } from '../planner-types.js';
import type { OrderingStrategy, StrategyContext } from './types.js';

/**
 * Least-in-flight ordering strategy (Task 10.3).
 * Prioritizes accounts with the lowest number of active concurrent requests.
 * Deterministic tie-breaking by original position.
 */
export class LeastInFlightOrderingStrategy implements OrderingStrategy {
  readonly name = 'least_in_flight';

  orderCandidates(
    candidates: RouteCandidate[],
    context: StrategyContext,
  ): RouteCandidate[] {
    if (candidates.length <= 1) {
      return [...candidates];
    }

    const registry = context.accountInFlight ?? defaultAccountInFlightRegistry;

    const mapped = candidates.map((cand, index) => ({
      candidate: cand,
      count: registry.getCount(cand.account.id),
      originalIndex: index,
    }));

    mapped.sort((a, b) => {
      if (a.count !== b.count) {
        return a.count - b.count;
      }
      return a.originalIndex - b.originalIndex;
    });

    return mapped.map((m) => m.candidate);
  }
}

export const leastInFlightOrderingStrategy = new LeastInFlightOrderingStrategy();
