import type { RouteCandidate } from '../planner-types.js';
import type { OrderingStrategy, StrategyContext } from './types.js';

function getCandidateKey(cand: RouteCandidate): string {
  return `${cand.provider}:${cand.modelId}:${cand.account.id}`;
}

function getCandidateWeight(cand: RouteCandidate): number {
  const w = cand.weight;
  if (typeof w === 'number' && Number.isFinite(w) && w >= 1) {
    return Math.floor(Math.min(1000, Math.max(1, w)));
  }
  return 1;
}

/**
 * Smooth Weighted Round-Robin (SWRR) Ordering Strategy (Task 10.2).
 * Integer weights 1 to 1000.
 * Deterministic sequence under a fixed eligibility set.
 * Statefully advances per-combo current weights on each request.
 */
export class WeightedOrderingStrategy implements OrderingStrategy {
  readonly name = 'weighted';
  // comboKey -> (candidateKey -> currentWeight)
  private currentWeights = new Map<string, Map<string, number>>();

  public reset(comboKey?: string): void {
    if (comboKey) {
      this.currentWeights.delete(comboKey);
    } else {
      this.currentWeights.clear();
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
    let cwMap = this.currentWeights.get(comboKey);
    if (!cwMap) {
      cwMap = new Map<string, number>();
      this.currentWeights.set(comboKey, cwMap);
    }

    const totalWeight = candidates.reduce((sum, c) => sum + getCandidateWeight(c), 0);

    // 1. Step SWRR for all candidates
    for (const cand of candidates) {
      const key = getCandidateKey(cand);
      const prev = cwMap.get(key) ?? 0;
      cwMap.set(key, prev + getCandidateWeight(cand));
    }

    // 2. Select the candidate with highest current weight (deterministic tie-break by original index)
    let bestIndex = 0;
    let maxWeight = -Infinity;

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!c) continue;
      const key = getCandidateKey(c);
      const w = cwMap.get(key) ?? 0;
      if (w > maxWeight) {
        maxWeight = w;
        bestIndex = i;
      }
    }

    const firstPick = candidates[bestIndex];
    if (!firstPick) {
      return [...candidates];
    }

    // 3. Decrement the selected candidate's weight by total weight
    const selectedKey = getCandidateKey(firstPick);
    cwMap.set(selectedKey, (cwMap.get(selectedKey) ?? 0) - totalWeight);

    // 4. Order remaining candidates for fallback by descending weight, breaking ties deterministically
    const remaining = candidates
      .filter((_, idx) => idx !== bestIndex)
      .sort((a, b) => {
        const diff = getCandidateWeight(b) - getCandidateWeight(a);
        if (diff !== 0) return diff;
        return candidates.indexOf(a) - candidates.indexOf(b);
      });

    return [firstPick, ...remaining];
  }
}

export const weightedOrderingStrategy = new WeightedOrderingStrategy();
