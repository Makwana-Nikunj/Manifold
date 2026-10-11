import type { RouteCandidate } from '../planner-types.js';
import type { OrderingStrategy, StrategyContext } from './types.js';

export function getTargetKey(cand: RouteCandidate): string {
  return `${cand.provider}:${cand.modelId}:${cand.account.id}`;
}

export interface LastGoodRecord {
  targetKey: string;
  timestamp: number;
}

/**
 * Last-Known-Good Ordering Strategy (Task 10.4).
 * Moves the last successful target to the front while eligible.
 * Decays after a TTL (default 60,000ms) so it never permanently pins.
 */
export class LastKnownGoodOrderingStrategy implements OrderingStrategy {
  readonly name = 'last_known_good';
  // comboKey -> record
  private records = new Map<string, LastGoodRecord>();

  public recordSuccess(comboName: string, cand: RouteCandidate, timestamp: number): void {
    this.records.set(comboName, {
      targetKey: getTargetKey(cand),
      timestamp,
    });
  }

  public recordSuccessByKey(comboName: string, targetKey: string, timestamp: number): void {
    this.records.set(comboName, {
      targetKey,
      timestamp,
    });
  }

  public getRecord(comboName: string): LastGoodRecord | undefined {
    return this.records.get(comboName);
  }

  public reset(comboName?: string): void {
    if (comboName) {
      this.records.delete(comboName);
    } else {
      this.records.clear();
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
    const record = this.records.get(comboKey);

    if (!record) {
      return [...candidates];
    }

    const rawTtl = context.strategyConfig?.['ttlMs'];
    const ttlMs =
      typeof rawTtl === 'number' && rawTtl > 0
        ? rawTtl
        : 60_000;

    // Check TTL decay
    if (context.now - record.timestamp > ttlMs) {
      this.records.delete(comboKey);
      return [...candidates];
    }

    // Find if the last known good target is in the eligible candidates list
    const foundIndex = candidates.findIndex((c) => getTargetKey(c) === record.targetKey);

    if (foundIndex === -1) {
      // Not eligible (e.g. in cooldown or filtered out)
      return [...candidates];
    }

    if (foundIndex === 0) {
      return [...candidates];
    }

    const target = candidates[foundIndex];
    if (!target) {
      return [...candidates];
    }
    const rest = candidates.filter((_, idx) => idx !== foundIndex);
    return [target, ...rest];
  }
}

export const lastKnownGoodOrderingStrategy = new LastKnownGoodOrderingStrategy();
