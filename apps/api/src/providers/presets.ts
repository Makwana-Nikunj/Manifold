import type { ProviderPreset } from './types.js';

export const PRESETS: Record<string, ProviderPreset> = {
  openai: {
    id: 'openai',
    displayName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    authHeader: 'bearer',
    suggestedModels: ['gpt-4o', 'gpt-4o-mini', 'o1', 'o3-mini'],
  },
  openrouter: {
    id: 'openrouter',
    displayName: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    authHeader: 'bearer',
    suggestedModels: [
      'openai/gpt-4o',
      'anthropic/claude-3.5-sonnet',
      'meta-llama/llama-3.3-70b-instruct',
    ],
  },
  groq: {
    id: 'groq',
    displayName: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    authHeader: 'bearer',
    quirks: {
      noReasoningEffort: true,
    },
    suggestedModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
  },
  deepseek: {
    id: 'deepseek',
    displayName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    authHeader: 'bearer',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
  },
  'fake-upstream': {
    id: 'fake-upstream',
    displayName: 'Fake Upstream (Testing)',
    baseUrl: 'http://127.0.0.1:4010/v1',
    authHeader: 'bearer',
    suggestedModels: ['mock-gpt-4o', 'mock-claude'],
  },
};

export function getPreset(id: string): ProviderPreset {
  const preset = PRESETS[id];
  if (!preset) {
    throw new Error(`Unknown provider preset: "${id}"`);
  }
  return preset;
}
