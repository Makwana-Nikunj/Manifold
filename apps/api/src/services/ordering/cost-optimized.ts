import { estimateInputTokens } from '../context-estimate.js';
import type { RouteCandidate } from '../planner-types.js';
import type { OrderingStrategy, StrategyContext } from './types.js';

/**
 * Cost-Optimized Ordering Strategy (Task 10.7).
 * Orders candidates ascending by known expected cost.
 * Calculates expected cost = (tokensInEst * priceIn + tokensOutEst * priceOut) / 1,000,000.
 * Unknown price models placed last or excluded depending on policy.
 */
export class CostOptimizedOrderingStrategy implements OrderingStrategy {
  readonly name = 'cost_optimized';

  orderCandidates(
    candidates: RouteCandidate[],
    context: StrategyContext,
  ): RouteCandidate[] {
    if (candidates.length <= 1) {
      return [...candidates];
    }

    const estimatedInputTokens = estimateInputTokens(context.request);
    const estimatedOutputTokens =
      context.request.max_tokens ??
      context.request.max_completion_tokens ??
      500;

    const onUnknownPrice = context.strategyConfig?.['onUnknownPrice'] ?? 'allow_last';

    const knownCost: Array<{ candidate: RouteCandidate; expectedCost: number; originalIndex: number }> = [];
    const unknownCost: Array<{ candidate: RouteCandidate; originalIndex: number }> = [];

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      if (!cand) continue;
      const modelRecord = context.snapshot.models.get(`${cand.provider}/${cand.modelId}`);

      const priceIn = modelRecord?.priceInputPerMtok ?? null;
      const priceOut = modelRecord?.priceOutputPerMtok ?? null;

      if (priceIn === null && priceOut === null) {
        unknownCost.push({ candidate: cand, originalIndex: i });
      } else {
        const inCost = (estimatedInputTokens * (priceIn ?? 0)) / 1_000_000;
        const outCost = (estimatedOutputTokens * (priceOut ?? 0)) / 1_000_000;
        const expectedCost = inCost + outCost;
        knownCost.push({ candidate: cand, expectedCost, originalIndex: i });
      }
    }

    // Sort known cost ascending (cheapest first)
    knownCost.sort((a, b) => {
      if (a.expectedCost !== b.expectedCost) return a.expectedCost - b.expectedCost;
      return a.originalIndex - b.originalIndex;
    });

    if (onUnknownPrice === 'exclude' || onUnknownPrice === 'block') {
      return knownCost.map((k) => k.candidate);
    }

    return [...knownCost.map((k) => k.candidate), ...unknownCost.map((u) => u.candidate)];
  }
}

export const costOptimizedOrderingStrategy = new CostOptimizedOrderingStrategy();
