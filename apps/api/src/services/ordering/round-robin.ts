import type { RouteCandidate } from '../planner-types.js';
import type { OrderingStrategy, StrategyContext } from './types.js';

/**
 * Round-robin ordering strategy (Task 10.1).
 * Maintains a per-combo cursor over eligible targets.
 * Advances cursor once per request.
 * Handles targets dynamically entering or leaving cooldown safely by using modular rotation.
 */
export class RoundRobinOrderingStrategy implements OrderingStrategy {
  readonly name = 'round_robin';
  private cursors = new Map<string, number>();

  public getCursor(comboKey: string): number {
    return this.cursors.get(comboKey) ?? 0;
  }

  public setCursor(comboKey: string, cursor: number): void {
    this.cursors.set(comboKey, cursor);
  }

  public reset(comboKey?: string): void {
    if (comboKey) {
      this.cursors.delete(comboKey);
    } else {
      this.cursors.clear();
    }
  }

  orderCandidates(
    candidates: RouteCandidate[],
    context: StrategyContext,
  ): RouteCandidate[] {
    if (candidates.length <= 1) {
      return [...candidates];
    }

    const comboKey = context.comboName ?? 'default';
    const currentCursor = this.cursors.get(comboKey) ?? 0;
    const startIdx = currentCursor % candidates.length;

    // Advance cursor once per request
    this.cursors.set(comboKey, (startIdx + 1) % candidates.length);

    // Rotate candidates starting at startIdx
    return [...candidates.slice(startIdx), ...candidates.slice(0, startIdx)];
  }
}

export const roundRobinOrderingStrategy = new RoundRobinOrderingStrategy();
