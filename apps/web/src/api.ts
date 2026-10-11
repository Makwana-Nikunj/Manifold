import type {
  ApiKey,
  Combo,
  ComboCandidate,
  GatewayModel,
  HealthStatus,
  ProviderAccount,
  ProviderPreset,
  SystemSettings,
  UsageEvent,
  UsageStep,
  UsageSummary,
} from './types.js';

class ApiError extends Error {
  code?: string;
  status: number;
  retryAfter?: number;

  constructor(message: string, status: number, code?: string, retryAfter?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('Accept', 'application/json');

  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let errMessage = `HTTP ${res.status}`;
    let errCode: string | undefined;
    const retryAfter = res.headers.get('Retry-After')
      ? parseInt(res.headers.get('Retry-After')!, 10)
      : undefined;

    try {
      const data = await res.json();
      if (data.error?.message) errMessage = data.error.message;
      if (data.error?.code) errCode = data.error.code;
    } catch {
      // Body not JSON
    }

    throw new ApiError(errMessage, res.status, errCode, retryAfter);
  }

  return (await res.json()) as T;
}

export const api = {
  // Auth
  async login(password: string): Promise<{ status: string }> {
    return request('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  async logout(): Promise<void> {
    await request('/api/admin/logout', { method: 'POST' });
  },

  async me(): Promise<{ authenticated: boolean; role: string }> {
    return request('/api/admin/me');
  },

  // Health
  async getHealthLive(): Promise<{ status: string }> {
    return request('/health/live');
  },

  async getHealthReady(): Promise<HealthStatus> {
    return request('/health/ready');
  },

  // Presets
  async getPresets(): Promise<ProviderPreset[]> {
    return request('/api/admin/provider-presets');
  },

  // Providers
  async getProviders(): Promise<ProviderAccount[]> {
    return request('/api/admin/providers');
  },

  async createProvider(data: {
    provider: string;
    label: string;
    apiKey: string;
    priority?: number;
    enabled?: boolean;
  }): Promise<ProviderAccount> {
    return request('/api/admin/providers', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateProvider(
    id: string,
    data: {
      label?: string;
      apiKey?: string;
      priority?: number;
      enabled?: boolean;
      status?: string;
    },
  ): Promise<ProviderAccount> {
    return request(`/api/admin/providers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  async deleteProvider(id: string): Promise<void> {
    await request(`/api/admin/providers/${id}`, { method: 'DELETE' });
  },

  async testProvider(id: string): Promise<{ status: string; latencyMs: number; error?: string }> {
    return request(`/api/admin/providers/${id}/test`, { method: 'POST' });
  },

  async refreshProviderModels(
    id: string,
  ): Promise<{ status: string; discoveredCount: number; models: string[] }> {
    return request(`/api/admin/providers/${id}/refresh-models`, { method: 'POST' });
  },

  // Models
  async getModels(): Promise<GatewayModel[]> {
    return request('/api/admin/models');
  },

  async createModel(data: {
    provider: string;
    modelId: string;
    displayName: string;
    contextLimit?: number | null;
    maxOutputTokens?: number | null;
    priceInputPerMtok?: number | null;
    priceOutputPerMtok?: number | null;
    priceCurrency?: string | null;
    capabilities: GatewayModel['capabilities'];
    enabled?: boolean;
  }): Promise<GatewayModel> {
    return request('/api/admin/models', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateModel(
    id: string,
    data: {
      displayName?: string;
      contextLimit?: number | null;
      maxOutputTokens?: number | null;
      priceInputPerMtok?: number | null;
      priceOutputPerMtok?: number | null;
      priceCurrency?: string | null;
      capabilities?: Partial<GatewayModel['capabilities']>;
      enabled?: boolean;
    },
  ): Promise<GatewayModel> {
    return request(`/api/admin/models/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  async deleteModel(id: string): Promise<void> {
    await request(`/api/admin/models/${id}`, { method: 'DELETE' });
  },

  // Combos
  async getCombos(): Promise<Combo[]> {
    return request('/api/admin/combos');
  },

  async createCombo(data: {
    name: string;
    description?: string | null;
    enabled?: boolean;
    policy: Combo['policy'];
    candidates: Array<{ provider: string; modelId: string }>;
  }): Promise<Combo> {
    return request('/api/admin/combos', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateCombo(
    id: string,
    data: {
      name?: string;
      description?: string | null;
      enabled?: boolean;
      policy?: Combo['policy'];
    },
  ): Promise<Combo> {
    return request(`/api/admin/combos/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  async deleteCombo(id: string): Promise<void> {
    await request(`/api/admin/combos/${id}`, { method: 'DELETE' });
  },

  async reorderCandidates(
    comboId: string,
    candidates: Array<{ provider: string; modelId: string }>,
  ): Promise<{ status: string; candidates: ComboCandidate[] }> {
    return request(`/api/admin/combos/${comboId}/candidates`, {
      method: 'PUT',
      body: JSON.stringify({ candidates }),
    });
  },

  async validateCombo(
    data: any,
  ): Promise<{ valid: boolean; errors: string[]; warnings: string[] }> {
    return request('/api/admin/combos/validate', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async planCombo(
    id: string,
    sampleRequest?: { messages?: unknown[]; tools?: unknown[]; task?: string; stream?: boolean },
  ): Promise<{
    comboId: string;
    comboName: string;
    canonicalName: string;
    strategy: string;
    estimatedInputTokens: number;
    worstCaseUpstreamCalls: number;
    orderedCandidates: Array<{
      provider: string;
      modelId: string;
      accountId: string;
      accountLabel: string;
      group?: string;
      weight?: number | null;
    }>;
    excludedTargets: Array<{
      provider: string;
      modelId: string;
      reason: string;
    }>;
  }> {
    return request(`/api/admin/combos/${id}/plan`, {
      method: 'POST',
      body: JSON.stringify(sampleRequest || {}),
    });
  },

  // Keys
  async getKeys(): Promise<ApiKey[]> {
    return request('/api/admin/keys');
  },

  async createKey(data: {
    label: string;
    scope?: { allowedModels?: string[]; allowedCombos?: string[] } | null;
    expiresAt?: string | null;
  }): Promise<{ key: ApiKey; rawKey: string }> {
    return request('/api/admin/keys', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async revokeKey(id: string): Promise<{ status: string; abortedRequests: number }> {
    return request(`/api/admin/keys/${id}/revoke`, { method: 'POST' });
  },

  async rotateKey(
    id: string,
    gracePeriodSeconds = 0,
  ): Promise<{ oldKey: ApiKey | null; newKey: ApiKey; rawKey: string; abortedRequests: number }> {
    return request(`/api/admin/keys/${id}/rotate`, {
      method: 'POST',
      body: JSON.stringify({ gracePeriodSeconds }),
    });
  },

  async deleteKey(id: string): Promise<void> {
    await request(`/api/admin/keys/${id}`, { method: 'DELETE' });
  },

  // Usage
  async getUsage(query?: {
    limit?: number;
    cursor?: string;
    status?: number;
    provider?: string;
    comboId?: string;
    strategy?: string;
  }): Promise<{ items: UsageEvent[]; nextCursor: string | null; count: number }> {
    const params = new URLSearchParams();
    if (query?.limit) params.set('limit', String(query.limit));
    if (query?.cursor) params.set('cursor', query.cursor);
    if (query?.status) params.set('status', String(query.status));
    if (query?.provider) params.set('provider', query.provider);
    if (query?.comboId) params.set('comboId', query.comboId);
    if (query?.strategy) params.set('strategy', query.strategy);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return request(`/api/admin/usage${qs}`);
  },

  async getUsageSummary(filters?: { comboId?: string; strategy?: string }): Promise<UsageSummary> {
    const params = new URLSearchParams();
    if (filters?.comboId) params.set('comboId', filters.comboId);
    if (filters?.strategy) params.set('strategy', filters.strategy);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return request(`/api/admin/usage/summary${qs}`);
  },

  async getUsageSteps(eventId: string): Promise<{ steps: UsageStep[] }> {
    return request(`/api/admin/usage/${eventId}/steps`);
  },

  // Settings
  async getSettings(): Promise<SystemSettings> {
    return request('/api/admin/settings');
  },
};
