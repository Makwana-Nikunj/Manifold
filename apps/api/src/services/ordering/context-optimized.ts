import { estimateInputTokens } from '../context-estimate.js';
import type { RouteCandidate } from '../planner-types.js';
import type { OrderingStrategy, StrategyContext } from './types.js';

/**
 * Context-Optimized Ordering Strategy (Task 10.6).
 * Selects best-fit models by context_limit against estimated input tokens.
 * Models with known limits that fit the prompt are prioritized ascending by limit (best fit).
 * Unknown limit models come next, followed by undersized models.
 */
export class ContextOptimizedOrderingStrategy implements OrderingStrategy {
  readonly name = 'context_optimized';

  orderCandidates(
    candidates: RouteCandidate[],
    context: StrategyContext,
  ): RouteCandidate[] {
    if (candidates.length <= 1) {
      return [...candidates];
    }

    const estimatedTokens = estimateInputTokens(context.request);

    const fitting: Array<{ candidate: RouteCandidate; limit: number; originalIndex: number }> = [];
    const unknown: Array<{ candidate: RouteCandidate; originalIndex: number }> = [];
    const undersized: Array<{ candidate: RouteCandidate; limit: number; originalIndex: number }> = [];

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      if (!cand) continue;
      const modelRecord = context.snapshot.models.get(`${cand.provider}/${cand.modelId}`);
      const limit = modelRecord?.contextLimit ?? null;

      if (limit === null || limit <= 0) {
        unknown.push({ candidate: cand, originalIndex: i });
      } else if (limit >= estimatedTokens) {
        fitting.push({ candidate: cand, limit, originalIndex: i });
      } else {
        undersized.push({ candidate: cand, limit, originalIndex: i });
      }
    }

    // Best-fit: smallest limit that satisfies the request first
    fitting.sort((a, b) => {
      if (a.limit !== b.limit) return a.limit - b.limit;
      return a.originalIndex - b.originalIndex;
    });

    // Undersized: largest limit first (closest to fitting)
    undersized.sort((a, b) => {
      if (a.limit !== b.limit) return b.limit - a.limit;
      return a.originalIndex - b.originalIndex;
    });

    return [
      ...fitting.map((f) => f.candidate),
      ...unknown.map((u) => u.candidate),
      ...undersized.map((s) => s.candidate),
    ];
  }
}

export const contextOptimizedOrderingStrategy = new ContextOptimizedOrderingStrategy();
