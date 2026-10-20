import type {
  ApiKey,
  Combo,
  ComboCandidate,
  GatewayModel,
  HealthStatus,
  ProviderAccount,
  ProviderPreset,
  ProvidersSummaryResponse,
  SystemSettings,
  UsageEvent,
  UsageStep,
  UsageSummary,
  UsageTimeseriesResponse,
  ActiveRequestsResponse,
  ComboDiscoveryResult,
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
    cache: 'no-store',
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

  // Presets & Summary
  async getPresets(): Promise<ProviderPreset[]> {
    return request('/api/admin/provider-presets');
  },

  async getProvidersSummary(): Promise<ProvidersSummaryResponse> {
    return request('/api/admin/providers/summary');
  },

  // Providers
  async getProviders(): Promise<ProviderAccount[]> {
    return request('/api/admin/providers');
  },

  async createProvider(data: {
    provider: string;
    label: string;
    apiKey?: string;
    authType?: string;
    priority?: number;
    enabled?: boolean;
    maskedIdentity?: string;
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
      maskedIdentity?: string;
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

  async reorderAccounts(preset: string, accountIds: string[]): Promise<ProviderAccount[]> {
    return request(`/api/admin/providers/${preset}/accounts/order`, {
      method: 'PUT',
      body: JSON.stringify({ accountIds }),
    });
  },

  async bulkAccountsAction(
    action: 'enable' | 'disable' | 'retest' | 'delete',
    accountIds: string[],
  ): Promise<{ status: string; affectedCount: number }> {
    return request('/api/admin/accounts/bulk', {
      method: 'POST',
      body: JSON.stringify({ action, accountIds }),
    });
  },

  async testProvider(id: string): Promise<{ status: string; latencyMs: number; error?: string }> {
    return request(`/api/admin/providers/${id}/test`, { method: 'POST' });
  },

  async testAllProviders(params?: {
    category?: string;
    providerIds?: string[];
  }): Promise<{ runId: string; total: number; status: string }> {
    return request('/api/admin/providers/test-all', {
      method: 'POST',
      body: JSON.stringify(params || {}),
    });
  },

  async getTestRun(id: string): Promise<{
    id: string;
    status: 'running' | 'completed' | 'cancelled';
    total: number;
    completed: number;
    results: Record<string, { id: string; provider: string; accountId: string; status: string; statusCode?: number; latencyMs?: number; error?: string }>;
  }> {
    return request(`/api/admin/providers/test-runs/${id}`);
  },

  async cancelTestRun(id: string): Promise<{ status: string; id: string }> {
    return request(`/api/admin/providers/test-runs/${id}`, { method: 'DELETE' });
  },

  async getProviderSettings(preset: string): Promise<{
    provider: string;
    autoFetchModels: boolean;
    autoSyncModels: boolean;
    autoHideFailedModels: boolean;
    noticeAck: Record<string, boolean> | null;
  }> {
    return request(`/api/admin/providers/${preset}/settings`);
  },

  async updateProviderSettings(
    preset: string,
    data: {
      autoFetchModels?: boolean;
      autoSyncModels?: boolean;
      autoHideFailedModels?: boolean;
      noticeAck?: Record<string, boolean> | null;
    },
  ): Promise<{
    provider: string;
    autoFetchModels: boolean;
    autoSyncModels: boolean;
    autoHideFailedModels: boolean;
    noticeAck: Record<string, boolean> | null;
  }> {
    return request(`/api/admin/providers/${preset}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  async importProviderModels(
    preset: string,
    apply?: boolean,
    selectedModels?: string[],
  ): Promise<{
    previewOnly: boolean;
    provider: string;
    discoveredTotal: number;
    newModels: string[];
    existingModels: string[];
    missingFromRemote: string[];
    applied: boolean;
  }> {
    return request(`/api/admin/providers/${preset}/models/import`, {
      method: 'POST',
      body: JSON.stringify({ apply, selectedModels }),
    });
  },

  async refreshProviderModels(
    id: string,
  ): Promise<{ status: string; discoveredCount: number; models: string[] }> {
    return request(`/api/admin/providers/${id}/refresh-models`, { method: 'POST' });
  },

  // Model Search & Custom Models
  async searchModels(q: string): Promise<{
    query: string;
    models: Array<{
      id: string;
      provider: string;
      modelId: string;
      displayName: string;
      source: string;
      capabilities: any;
      priceInputPerMtok?: number | null;
      priceOutputPerMtok?: number | null;
      enabled: boolean;
      visible?: boolean;
    }>;
    matchingProviders: string[];
  }> {
    return request(`/api/admin/models/search?q=${encodeURIComponent(q)}`);
  },

  async createCustomModel(data: {
    provider: string;
    modelId: string;
    displayName?: string;
    apiFormat?: string;
    endpoints?: Array<'chat' | 'embeddings'>;
    vision?: boolean;
    contextLimit?: number;
    maxOutputTokens?: number;
  }): Promise<GatewayModel> {
    return request('/api/admin/models/custom', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async testModel(
    modelOrProvider: string,
    modelId?: string,
  ): Promise<{ status: string; modelId: string; testedAt: string; latencyMs?: number; error?: string }> {
    let p = modelOrProvider;
    let m = modelId;
    if (!m && modelOrProvider.includes('/')) {
      const parts = modelOrProvider.split('/');
      p = parts[0] || modelOrProvider;
      m = parts.slice(1).join('/');
    }
    return request(`/api/admin/models/${encodeURIComponent(p)}/${encodeURIComponent(m || '')}/test`, { method: 'POST' });
  },

  async testAllProviderModels(
    preset: string,
    autoHideFailed?: boolean,
  ): Promise<{ preset: string; testedCount: number; results: Record<string, { status: string; latencyMs: number }> }> {
    return request(`/api/admin/providers/${preset}/models/test-all`, {
      method: 'POST',
      body: JSON.stringify({ autoHideFailed }),
    });
  },

  // Playground
  async runPlayground(data: {
    provider: string;
    modelId: string;
    messages: Array<{ role: string; content: string }>;
    stream?: boolean;
    max_tokens?: number;
    temperature?: number;
  }): Promise<any> {
    return request('/api/admin/playground', {
      method: 'POST',
      body: JSON.stringify(data),
    });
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
      visible?: boolean;
      apiFormat?: string;
      supportedEndpoints?: string[];
    },
  ): Promise<GatewayModel> {
    return request(`/api/admin/models/${encodeURIComponent(id)}`, {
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
      strategy?: string;
      strategyConfig?: Record<string, unknown> | null;
      budget?: Record<string, unknown> | null;
      policy?: Combo['policy'];
      candidates?: Array<{ provider: string; modelId: string; group?: string; weight?: number | null }>;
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

  async getComboDiscovery(
    comboId: string,
    filter?: { onlyFree?: boolean; minElo?: number; category?: string; provider?: string },
  ): Promise<ComboDiscoveryResult> {
    const params = new URLSearchParams();
    if (filter?.onlyFree !== undefined) params.set('onlyFree', String(filter.onlyFree));
    if (filter?.minElo !== undefined) params.set('minElo', String(filter.minElo));
    if (filter?.category) params.set('category', filter.category);
    if (filter?.provider) params.set('provider', filter.provider);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return request(`/api/admin/combos/${comboId}/discover-models${qs}`);
  },

  async autoAddComboModels(
    comboId: string,
    payload?: {
      models?: Array<{ provider: string; modelId: string; group?: string; weight?: number }>;
      autoTopFree?: boolean;
    },
  ): Promise<{ combo: Combo; addedCount: number; addedModels?: Array<{ provider: string; modelId: string }> }> {
    return request(`/api/admin/combos/${comboId}/auto-add`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },

  async rearrangeComboCandidates(
    comboId: string,
    criterion: 'highest_benchmark' | 'free_first' | 'pareto_optimal' | 'coding_performance' | 'reasoning_performance',
  ): Promise<{ combo: Combo; criterion: string; candidates: any[] }> {
    return request(`/api/admin/combos/${comboId}/rearrange`, {
      method: 'POST',
      body: JSON.stringify({ criterion }),
    });
  },

  async getBenchmarkLeaderboard(): Promise<{ models: any[] }> {
    return request('/api/admin/benchmarks/leaderboard');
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

  async getUsageTimeseries(params?: {
    granularity?: 'day' | 'week' | 'month';
    comboId?: string;
    strategy?: string;
    provider?: string;
  }): Promise<UsageTimeseriesResponse> {
    const q = new URLSearchParams();
    if (params?.granularity) q.set('granularity', params.granularity);
    if (params?.comboId) q.set('comboId', params.comboId);
    if (params?.strategy) q.set('strategy', params.strategy);
    if (params?.provider) q.set('provider', params.provider);
    const qs = q.toString() ? `?${q.toString()}` : '';
    return request(`/api/admin/usage/timeseries${qs}`);
  },

  async getUsageSteps(eventId: string): Promise<{ steps: UsageStep[] }> {
    return request(`/api/admin/usage/${eventId}/steps`);
  },

  // Settings
  async getSettings(): Promise<SystemSettings> {
    return request('/api/admin/settings');
  },

  // OAuth (§6.3, Phase 18)
  async startOAuth(preset: string, accountId?: string): Promise<{
    flowId: string;
    flowType: 'pkce' | 'device';
    authorizationUrl?: string;
    userCode?: string;
    verificationUri?: string;
    expiresAt?: string;
    intervalS?: number;
  }> {
    return request(`/api/admin/oauth/${preset}/start`, {
      method: 'POST',
      body: JSON.stringify({ accountId }),
    });
  },

  async completeOAuth(code: string, state: string): Promise<{
    flowId: string;
    status: string;
    accountId: string;
    maskedIdentity: string;
  }> {
    return request('/api/admin/oauth/complete', {
      method: 'POST',
      body: JSON.stringify({ code, state }),
    });
  },

  async getOAuthFlow(id: string): Promise<{
    flowId: string;
    flowType: string;
    status: string;
    accountId?: string;
    userCode?: string;
    verificationUri?: string;
    intervalS?: number;
    expiresAt: string;
  }> {
    return request(`/api/admin/oauth/flows/${id}`);
  },

  async cancelOAuthFlow(id: string): Promise<{ success: boolean }> {
    return request(`/api/admin/oauth/flows/${id}`, { method: 'DELETE' });
  },

  async reconnectAccount(id: string): Promise<{
    flowId: string;
    flowType: 'pkce' | 'device';
    authorizationUrl?: string;
    userCode?: string;
    verificationUri?: string;
    expiresAt?: string;
    intervalS?: number;
  }> {
    return request(`/api/admin/accounts/${id}/reconnect`, { method: 'POST' });
  },

  async getActiveRequests(): Promise<ActiveRequestsResponse> {
    try {
      return await request<ActiveRequestsResponse>('/api/admin/active-requests');
    } catch {
      return { active: [], recent: [] };
    }
  },

  subscribeActiveRequests(onUpdate: (data: ActiveRequestsResponse) => void): () => void {
    let closed = false;
    let pollTimer: any = null;
    let es: EventSource | null = null;

    const startPolling = () => {
      if (closed || pollTimer) return;
      pollTimer = setInterval(async () => {
        try {
          const res = await api.getActiveRequests();
          if (!closed) onUpdate(res);
        } catch {
          // ignore transient poll errors
        }
      }, 1200);
    };

    try {
      es = new EventSource('/api/admin/events/stream', { withCredentials: true });
      es.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed && Array.isArray(parsed.active)) {
            onUpdate(parsed);
          }
        } catch {
          // ignore json parse error on heartbeat
        }
      };
      es.onerror = () => {
        if (!closed) {
          if (es) {
            es.close();
            es = null;
          }
          startPolling();
        }
      };
    } catch {
      startPolling();
    }

    return () => {
      closed = true;
      if (es) {
        es.close();
        es = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };
  },
};
