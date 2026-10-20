import { describe, expect, it } from 'vitest';
import { reorderCandidatesByCriterion } from '../../src/services/benchmarks/discovery.js';

describe('Candidate Benchmark Reordering Engine', () => {
  it('highest_benchmark orders candidates by Arena Elo descending', () => {
    const candidates = [
      { provider: 'openai', modelId: 'gpt-4o-mini' }, // ~1272 Elo
      { provider: 'anthropic', modelId: 'claude-3-5-sonnet-20241022' }, // ~1354 Elo
      { provider: 'deepseek', modelId: 'deepseek-r1' }, // ~1342 Elo
    ];

    const reordered = reorderCandidatesByCriterion(candidates, 'highest_benchmark');

    expect(reordered[0].modelId).toBe('claude-3-5-sonnet-20241022');
    expect(reordered[1].modelId).toBe('deepseek-r1');
    expect(reordered[2].modelId).toBe('gpt-4o-mini');
  });

  it('free_first orders 100% free models first by Elo, then paid models by Elo', () => {
    const candidates = [
      { provider: 'anthropic', modelId: 'claude-3-5-sonnet-20241022' }, // Paid $3/$15, 1354 Elo
      { provider: 'openrouter', modelId: 'deepseek/deepseek-chat:free' }, // Free $0, 1324 Elo
      { provider: 'openrouter', modelId: 'meta-llama/llama-3.3-70b-instruct:free' }, // Free $0, 1310 Elo
      { provider: 'openai', modelId: 'gpt-4o' }, // Paid $2.5/$10, 1338 Elo
    ];

    const reordered = reorderCandidatesByCriterion(candidates, 'free_first');

    // Free tier models must appear first
    expect(reordered[0].modelId).toBe('deepseek/deepseek-chat:free');
    expect(reordered[1].modelId).toBe('meta-llama/llama-3.3-70b-instruct:free');
    // Then paid models sorted by Elo
    expect(reordered[2].modelId).toBe('claude-3-5-sonnet-20241022');
    expect(reordered[3].modelId).toBe('gpt-4o');
  });

  it('reorderCandidatesByCriterion supports coding_performance and reasoning_performance', () => {
    const candidates = [
      { provider: 'openai', modelId: 'gpt-4o' }, // Code 90.2
      { provider: 'anthropic', modelId: 'claude-3-5-sonnet-20241022' }, // Code 93.7
      { provider: 'deepseek', modelId: 'deepseek-r1' }, // Code 91.8
    ];

    const codeSorted = reorderCandidatesByCriterion(candidates, 'coding_performance');
    expect(codeSorted[0].modelId).toBe('claude-3-5-sonnet-20241022');
    expect(codeSorted[1].modelId).toBe('deepseek-r1');
    expect(codeSorted[2].modelId).toBe('gpt-4o');

    const reasonSorted = reorderCandidatesByCriterion(candidates, 'reasoning_performance');
    expect(reasonSorted[0].modelId).toBe('deepseek-r1'); // Reasoning 94.5
  });
});
