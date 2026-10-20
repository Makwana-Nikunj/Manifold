import type { ComboCandidateInput, ComboRearrangeCriterion, ModelBenchmarkRating } from '@manifold/shared';
import { request as undiciRequest } from 'undici';
import { getModelBenchmarkRating, MODEL_BENCHMARK_RATINGS } from './ratings.js';

export interface DiscoveredModelRecommendation {
  provider: string;
  modelId: string;
  displayName: string;
  arenaElo: number;
  codingScore?: number;
  reasoningScore?: number;
  isFree: boolean;
  priceInputPerMtok: number | null;
  priceOutputPerMtok: number | null;
  contextLength?: number;
  reason: string;
  tags: string[];
  alreadyInCombo: boolean;
}

export interface ComboDiscoveryResult {
  comboId: string;
  comboName: string;
  currentCandidatesCount: number;
  currentAvgElo: number;
  currentFreeCount: number;
  recommendations: DiscoveredModelRecommendation[];
  topFreeModels: DiscoveredModelRecommendation[];
  topBenchmarkModels: DiscoveredModelRecommendation[];
}

/**
 * Fetches live models from OpenRouter catalog to discover new free and high-ranking models.
 */
export async function fetchLiveOpenRouterModels(): Promise<ModelBenchmarkRating[]> {
  try {
    const res = await undiciRequest('https://openrouter.ai/api/v1/models', {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      headersTimeout: 6000,
      bodyTimeout: 6000,
    });

    if (res.statusCode !== 200) {
      return MODEL_BENCHMARK_RATINGS;
    }

    const data = (await res.body.json()) as {
      data?: Array<{
        id: string;
        name?: string;
        description?: string;
        pricing?: { prompt?: string; completion?: string };
        context_length?: number;
      }>;
    };

    if (!data.data || !Array.isArray(data.data)) {
      return MODEL_BENCHMARK_RATINGS;
    }

    const liveRatings: ModelBenchmarkRating[] = [];
    for (const item of data.data) {
      const promptNum = parseFloat(item.pricing?.prompt || '-1');
      const complNum = parseFloat(item.pricing?.completion || '-1');
      const isPromptFree = promptNum === 0 || item.pricing?.prompt === '0' || item.pricing?.prompt === '0.0';
      const isComplFree = complNum === 0 || item.pricing?.completion === '0' || item.pricing?.completion === '0.0';
      const isExplicitFree = item.id.endsWith(':free');
      const isFree = isExplicitFree || (isPromptFree && isComplFree);

      const baseRating = getModelBenchmarkRating(item.id, 'openrouter');
      const priceInput = isFree ? 0 : promptNum > 0 ? promptNum * 1_000_000 : baseRating.priceInputPerMtok;
      const priceOutput = isFree ? 0 : complNum > 0 ? complNum * 1_000_000 : baseRating.priceOutputPerMtok;

      liveRatings.push({
        modelId: item.id,
        provider: 'openrouter',
        displayName: item.name || item.id,
        arenaElo: baseRating.arenaElo,
        codingScore: baseRating.codingScore,
        reasoningScore: baseRating.reasoningScore,
        isFree, // Strictly from actual OpenRouter pricing and :free tag!
        priceInputPerMtok: priceInput,
        priceOutputPerMtok: priceOutput,
        contextLength: item.context_length || baseRating.contextLength,
        strengths: baseRating.strengths,
      });
    }

    return liveRatings;
  } catch {
    // If external call fails or is rate-limited, fallback reliably to curated dataset
    return MODEL_BENCHMARK_RATINGS;
  }
}

/**
 * Analyzes a Combo and discovers better & free model recommendations across configured providers.
 */
export async function discoverModelsForCombo(
  combo: { id: string; name: string; candidates: ComboCandidateInput[] },
  options?: {
    filter?: { freeOnly?: boolean; minElo?: number; provider?: string };
    configuredProviders?: string[];
    registeredModels?: Array<{
      provider: string;
      modelId: string;
      displayName?: string;
      priceInputPerMtok?: number | null;
      priceOutputPerMtok?: number | null;
      contextLimit?: number | null;
    }>;
  },
): Promise<ComboDiscoveryResult> {
  const configuredSet =
    options?.configuredProviders && options.configuredProviders.length > 0
      ? new Set(options.configuredProviders.map((p) => p.toLowerCase()))
      : null;

  // Only query live OpenRouter catalog if openrouter is in configured providers (or no filter set)
  let liveCatalog: ModelBenchmarkRating[] = [];
  if (!configuredSet || configuredSet.has('openrouter')) {
    liveCatalog = await fetchLiveOpenRouterModels();
  }

  // Combine curated, registered, and live catalog
  const catalogMap = new Map<string, ModelBenchmarkRating>();

  // Add registered models from Manifold DB
  if (options?.registeredModels) {
    for (const rm of options.registeredModels) {
      if (configuredSet && !configuredSet.has(rm.provider.toLowerCase())) continue;
      const baseRating = getModelBenchmarkRating(rm.modelId, rm.provider);
      const isExplicitFree = rm.modelId.endsWith(':free');
      const isPriceFree = rm.priceInputPerMtok === 0 && rm.priceOutputPerMtok === 0;
      const isFree = isExplicitFree || isPriceFree || (rm.priceInputPerMtok == null && baseRating.isFree);
      catalogMap.set(`${rm.provider}/${rm.modelId}`.toLowerCase(), {
        modelId: rm.modelId,
        provider: rm.provider,
        displayName: rm.displayName || rm.modelId,
        arenaElo: baseRating.arenaElo,
        codingScore: baseRating.codingScore,
        reasoningScore: baseRating.reasoningScore,
        isFree,
        priceInputPerMtok: rm.priceInputPerMtok ?? baseRating.priceInputPerMtok,
        priceOutputPerMtok: rm.priceOutputPerMtok ?? baseRating.priceOutputPerMtok,
        contextLength: rm.contextLimit ?? baseRating.contextLength,
        strengths: baseRating.strengths,
      });
    }
  }

  // Add curated dataset if provider is configured
  for (const m of MODEL_BENCHMARK_RATINGS) {
    if (configuredSet && !configuredSet.has(m.provider.toLowerCase())) continue;
    const key = `${m.provider}/${m.modelId}`.toLowerCase();
    if (!catalogMap.has(key)) {
      catalogMap.set(key, m);
    }
  }

  // Add live OpenRouter catalog
  for (const m of liveCatalog) {
    if (configuredSet && !configuredSet.has('openrouter')) continue;
    catalogMap.set(`${m.provider}/${m.modelId}`.toLowerCase(), m);
  }

  const existingKeys = new Set(
    combo.candidates.map((c) => `${c.provider}/${c.modelId}`.toLowerCase()),
  );

  // Compute current combo benchmark stats
  let totalElo = 0;
  let freeCount = 0;
  for (const c of combo.candidates) {
    const rating = getModelBenchmarkRating(c.modelId, c.provider);
    totalElo += rating.arenaElo;
    if (rating.isFree) freeCount++;
  }
  const currentAvgElo = combo.candidates.length > 0 ? Math.round(totalElo / combo.candidates.length) : 1200;

  const recommendations: DiscoveredModelRecommendation[] = [];

  for (const model of catalogMap.values()) {
    // 1. Filter by configured providers
    if (configuredSet && !configuredSet.has(model.provider.toLowerCase())) {
      continue;
    }

    // 2. Filter by provider query if selected
    if (options?.filter?.provider && options.filter.provider !== 'all') {
      if (model.provider.toLowerCase() !== options.filter.provider.toLowerCase()) {
        continue;
      }
    }

    // 3. Free only filter
    if (options?.filter?.freeOnly && !model.isFree) continue;

    // 4. Min Elo filter
    if (options?.filter?.minElo && model.arenaElo < options.filter.minElo) continue;

    const alreadyInCombo = existingKeys.has(`${model.provider}/${model.modelId}`.toLowerCase());
    const tags: string[] = [];
    const reasons: string[] = [];

    if (model.isFree) {
      tags.push('100% Free');
      reasons.push('$0 Cost Token Tier');
    }

    if (model.arenaElo > currentAvgElo) {
      const diff = model.arenaElo - currentAvgElo;
      tags.push(`+${diff} Elo`);
      reasons.push(`Outperforms combo average by +${diff} Arena Elo points`);
    }

    if (model.codingScore && model.codingScore >= 90) {
      tags.push('Top Coder');
      reasons.push(`Superior coding capability (${model.codingScore} benchmark score)`);
    }

    if (model.reasoningScore && model.reasoningScore >= 92) {
      tags.push('SOTA Reasoning');
      reasons.push(`Advanced chain-of-thought & logic proofs (${model.reasoningScore} score)`);
    }

    // Include if it provides meaningful improvement or free-tier savings
    if (reasons.length > 0) {
      recommendations.push({
        provider: model.provider,
        modelId: model.modelId,
        displayName: model.displayName,
        arenaElo: model.arenaElo,
        codingScore: model.codingScore,
        reasoningScore: model.reasoningScore,
        isFree: model.isFree,
        priceInputPerMtok: model.priceInputPerMtok ?? null,
        priceOutputPerMtok: model.priceOutputPerMtok ?? null,
        contextLength: model.contextLength,
        reason: reasons.join(' · '),
        tags,
        alreadyInCombo,
      });
    }
  }

  // Sort recommendations: Free first, then highest Elo
  recommendations.sort((a, b) => {
    if (a.alreadyInCombo !== b.alreadyInCombo) {
      return a.alreadyInCombo ? 1 : -1;
    }
    if (a.isFree !== b.isFree) {
      return a.isFree ? -1 : 1;
    }
    return b.arenaElo - a.arenaElo;
  });

  const topFreeModels = recommendations.filter((r) => r.isFree && !r.alreadyInCombo).slice(0, 5);
  const topBenchmarkModels = recommendations.filter((r) => !r.alreadyInCombo).sort((a, b) => b.arenaElo - a.arenaElo).slice(0, 5);

  return {
    comboId: combo.id,
    comboName: combo.name,
    currentCandidatesCount: combo.candidates.length,
    currentAvgElo,
    currentFreeCount: freeCount,
    recommendations: recommendations.slice(0, 20),
    topFreeModels,
    topBenchmarkModels,
  };
}

/**
 * Reorders combo candidates based on the specified benchmark criteria.
 */
export function reorderCandidatesByCriterion(
  candidates: ComboCandidateInput[],
  criterion: ComboRearrangeCriterion = 'highest_benchmark',
): ComboCandidateInput[] {
  const rated = candidates.map((c, index) => {
    const rating = getModelBenchmarkRating(c.modelId, c.provider);
    return {
      candidate: c,
      rating,
      originalIndex: index,
    };
  });

  switch (criterion) {
    case 'highest_benchmark':
      // Sort strictly by Arena Elo descending
      rated.sort((a, b) => {
        if (b.rating.arenaElo !== a.rating.arenaElo) {
          return b.rating.arenaElo - a.rating.arenaElo;
        }
        return a.originalIndex - b.originalIndex;
      });
      break;

    case 'free_first':
      // 100% Free models first (sorted by Elo), followed by paid models (sorted by Elo)
      rated.sort((a, b) => {
        if (a.rating.isFree !== b.rating.isFree) {
          return a.rating.isFree ? -1 : 1;
        }
        if (b.rating.arenaElo !== a.rating.arenaElo) {
          return b.rating.arenaElo - a.rating.arenaElo;
        }
        return a.originalIndex - b.originalIndex;
      });
      break;

    case 'pareto_optimal':
      // Maximize Elo per blended dollar cost
      rated.sort((a, b) => {
        const costA = (a.rating.priceInputPerMtok ?? 0) + (a.rating.priceOutputPerMtok ?? 0);
        const costB = (b.rating.priceInputPerMtok ?? 0) + (b.rating.priceOutputPerMtok ?? 0);
        const scoreA = (a.rating.arenaElo / 1000) / (1 + costA * 0.3);
        const scoreB = (b.rating.arenaElo / 1000) / (1 + costB * 0.3);
        if (scoreB !== scoreA) {
          return scoreB - scoreA;
        }
        return a.originalIndex - b.originalIndex;
      });
      break;

    case 'coding_performance':
      // Sort by coding benchmark score descending
      rated.sort((a, b) => {
        const codeA = a.rating.codingScore ?? a.rating.arenaElo * 0.07;
        const codeB = b.rating.codingScore ?? b.rating.arenaElo * 0.07;
        if (codeB !== codeA) {
          return codeB - codeA;
        }
        return a.originalIndex - b.originalIndex;
      });
      break;

    case 'reasoning_performance':
      // Sort by reasoning benchmark score descending
      rated.sort((a, b) => {
        const rA = a.rating.reasoningScore ?? a.rating.arenaElo * 0.07;
        const rB = b.rating.reasoningScore ?? b.rating.arenaElo * 0.07;
        if (rB !== rA) {
          return rB - rA;
        }
        return a.originalIndex - b.originalIndex;
      });
      break;
  }

  return rated.map((r) => r.candidate);
}
