import type { RouteCandidate } from '../planner-types.js';
import type { OrderingStrategy, StrategyContext } from './types.js';

export class PriorityOrderingStrategy implements OrderingStrategy {
  readonly name = 'priority';

  orderCandidates(
    candidates: RouteCandidate[],
    _context: StrategyContext,
  ): RouteCandidate[] {
    // Initial baseline implementation: preserves priority order established by combo positions & account priorities
    return [...candidates];
  }
}

export const priorityOrderingStrategy = new PriorityOrderingStrategy();
