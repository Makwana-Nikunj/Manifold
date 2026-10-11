import type { ConfigSnapshot } from '../snapshot/manager.js';
import type { ValidatedChatRequest } from '../routes/v1/validation.js';
import { defaultHealthState, HealthState } from './health-state.js';
import {
  isComboAllowedByKeyScope,
  isModelAllowedByKeyScope,
  planRoute,
  type PlanOptions,
  type RouteCandidate,
  type RoutePlan,
} from './planner.js';

export {
  planRoute,
  isModelAllowedByKeyScope,
  isComboAllowedByKeyScope,
  type PlanOptions,
  type RouteCandidate,
  type RoutePlan,
};
export { HealthState, defaultHealthState };

/**
 * Resolves a requested model name using the pure planner (§6.4).
 * Backward-compatible helper with default health state.
 */
export function resolveModelRoute(
  requestedModel: string,
  snapshot: ConfigSnapshot,
  health: HealthState = defaultHealthState,
  request?: ValidatedChatRequest,
  options?: PlanOptions,
): RoutePlan {
  const req = request ?? { model: requestedModel, messages: [] };
  return planRoute(requestedModel, req, snapshot, health, options);
}
