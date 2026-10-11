import type { ValidatedChatRequest } from '../../routes/v1/validation.js';
import type { ConfigSnapshot } from '../../snapshot/manager.js';
import type { Clock } from '../clock.js';
import type { HealthState } from '../health-state.js';
import type { RouteCandidate } from '../planner-types.js';
import type { Rng } from '../rng.js';

export interface StrategyContext {
  request: ValidatedChatRequest;
  snapshot: ConfigSnapshot;
  health: HealthState;
  now: number;
  clock?: Clock;
  rng?: Rng;
  strategyConfig?: Record<string, unknown> | null;
}

export interface OrderingStrategy {
  readonly name: string;
  orderCandidates(
    candidates: RouteCandidate[],
    context: StrategyContext,
  ): RouteCandidate[];
}
