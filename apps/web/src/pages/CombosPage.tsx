import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import { isModelFree } from './ProviderDetailPage.js';
import type {
  Combo,
  GatewayModel,
  ProviderAccount,
  ProviderPreset,
  ComboDiscoveryResult,
  DiscoveredModelRecommendation,
} from '../types.js';

const TIER1_STRATEGIES = [
  { id: 'fallback', label: 'Fallback Chain (Priority Order)' },
  { id: 'round_robin', label: 'Round-Robin (Per-Combo Rotation)' },
  { id: 'weighted', label: 'Weighted (Smooth Round-Robin)' },
  { id: 'least_in_flight', label: 'Least In-Flight (Lowest Active Load)' },
  { id: 'p2c', label: 'Power of Two Choices (P2C Low-Latency)' },
  { id: 'last_known_good', label: 'Last-Known-Good (Stickiness with TTL)' },
  { id: 'context_optimized', label: 'Context-Optimized (Best-Fit Window)' },
  { id: 'cost_optimized', label: 'Cost-Optimized (Cheapest Eligible)' },
  { id: 'smart', label: 'Smart Rules Engine (Task & Size Match)' },
];

export interface DraftCandidate {
  provider: string;
  modelId: string;
  group: string;
  weight: number;
  accountId?: string | null;
}

const stripComboPrefix = (name: string) =>
  name.startsWith('combo/') ? name.slice('combo/'.length) : name;

export function CombosPage() {
  const [combos, setCombos] = useState<Combo[]>([]);
  const [models, setModels] = useState<GatewayModel[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Edit / reorder state
  const [reorderedCandidates, setReorderedCandidates] = useState<
    Record<
      string,
      Array<{
        provider: string;
        modelId: string;
        group?: string;
        weight?: number | null;
        accountAllowlist?: string[] | null;
      }>
    >
  >({});
  const [savingReorderId, setSavingReorderId] = useState<string | null>(null);

  // Create / Edit combo modal state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [editingCombo, setEditingCombo] = useState<Combo | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isEnabled, setIsEnabled] = useState(true);
  const [strategy, setStrategy] = useState('fallback');
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [deadlineMs, setDeadlineMs] = useState(60000);
  const [ttftTimeoutMs, setTtftTimeoutMs] = useState(15000);
  const [allowFallback, setAllowFallback] = useState(true);
  const [selectedCandidates, setSelectedCandidates] = useState<DraftCandidate[]>([]);

  // 3-Step Candidate Picker State (1. Provider -> 2. Model -> 3. Account)
  const [pickerProvider, setPickerProvider] = useState<string>('');
  const [pickerModelId, setPickerModelId] = useState<string>('');
  const [pickerAccountId, setPickerAccountId] = useState<string>('');
  const [modelSearchQuery, setModelSearchQuery] = useState<string>('');
  const [customModelId, setCustomModelId] = useState<string>('');
  const [isCustomModel, setIsCustomModel] = useState<boolean>(false);
  const [candidateWeight, setCandidateWeight] = useState<number>(1);
  const [candidateGroup, setCandidateGroup] = useState<string>('main');

  const [maxCostPerRequest, setMaxCostPerRequest] = useState<number | ''>('');
  const [maxCostPerWindow, setMaxCostPerWindow] = useState<number | ''>('');
  const [maxTokensPerRequest, setMaxTokensPerRequest] = useState<number | ''>('');
  const [maxTokensPerWindow, setMaxTokensPerWindow] = useState<number | ''>('');
  const [windowSeconds, setWindowSeconds] = useState<number>(3600);
  const [onUnknownPrice, setOnUnknownPrice] = useState<'block' | 'allow_and_flag'>('block');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Explain / Plan preview state
  const [explainCombo, setExplainCombo] = useState<Combo | null>(null);
  const [explainTask, setExplainTask] = useState<string>('');
  const [explainPrompt, setExplainPrompt] = useState<string>(
    'Provide a structured summary of the core findings.',
  );
  const [explainLoading, setExplainLoading] = useState(false);
  const [explainResult, setExplainResult] = useState<any | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);

  // Benchmark ratings state
  const [benchmarkMap, setBenchmarkMap] = useState<Record<string, any>>({});

  // Discovery modal state
  const [discoveryCombo, setDiscoveryCombo] = useState<Combo | null>(null);
  const [discoveryLoading, setDiscoveryLoading] = useState(false);
  const [discoveryData, setDiscoveryData] = useState<ComboDiscoveryResult | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [discoveryOnlyFree, setDiscoveryOnlyFree] = useState(false);
  const [discoveryMinElo, setDiscoveryMinElo] = useState<number | ''>('');
  const [discoveryCategory, setDiscoveryCategory] = useState<string>('all');
  const [discoveryProvider, setDiscoveryProvider] = useState<string>('all');
  const [discoveryTab, setDiscoveryTab] = useState<'discover' | 'compare'>('discover');
  const [compareList, setCompareList] = useState<DiscoveredModelRecommendation[]>([]);
  const [actionSuccessMsg, setActionSuccessMsg] = useState<string | null>(null);
  const [rearrangingComboId, setRearrangingComboId] = useState<string | null>(null);

  const configuredProvidersList = useMemo(() => {
    const list: string[] = [];
    for (const a of accounts) {
      if (a.enabled && !list.includes(a.provider.toLowerCase())) {
        list.push(a.provider.toLowerCase());
      }
    }
    return list;
  }, [accounts]);

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [comboList, modelList, presetList, accountList] = await Promise.all([
        api.getCombos(),
        api.getModels(),
        api.getPresets(),
        api.getProviders(),
      ]);
      setCombos(comboList);
      setModels(modelList);
      setPresets(presetList);
      setAccounts(accountList);

      // Fetch benchmark leaderboard
      try {
        const leaderboard = await api.getBenchmarkLeaderboard();
        const bMap: Record<string, any> = {};
        for (const m of leaderboard.models || []) {
          bMap[m.modelId.toLowerCase()] = m;
          bMap[`${m.provider}/${m.modelId}`.toLowerCase()] = m;
        }
        setBenchmarkMap(bMap);
      } catch {
        // non-fatal
      }

      // Initialize reordered candidates map
      const initialMap: Record<
        string,
        Array<{
          provider: string;
          modelId: string;
          group?: string;
          weight?: number | null;
          accountAllowlist?: string[] | null;
        }>
      > = {};
      for (const c of comboList) {
        initialMap[c.id] = c.candidates.map((cand) => ({
          provider: cand.provider,
          modelId: cand.modelId,
          group: cand.group,
          weight: cand.weight,
          accountAllowlist: (cand as any).accountAllowlist ?? null,
        }));
      }
      setReorderedCandidates(initialMap);

      if (presetList.length > 0) {
        const firstConfigured = accountList.find((a) => a.enabled)?.provider || presetList[0]?.id || '';
        setPickerProvider(firstConfigured);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load combos');
    } finally {
      setLoading(false);
    }
  };

  const getBenchmarkRating = (provider: string, modelId: string) => {
    const normProv = (provider || '').toLowerCase();
    const normModel = (modelId || '').toLowerCase();
    if (benchmarkMap[`${normProv}/${normModel}`]) {
      return benchmarkMap[`${normProv}/${normModel}`];
    }
    if (benchmarkMap[normModel]) {
      return benchmarkMap[normModel];
    }
    const baseModel = normModel.includes('/') ? normModel.split('/')[1] : normModel;
    if (baseModel && benchmarkMap[baseModel]) {
      return benchmarkMap[baseModel];
    }
    for (const [key, rating] of Object.entries(benchmarkMap)) {
      if (baseModel && (key.includes(baseModel) || baseModel.includes(key))) {
        return rating;
      }
    }
    return null;
  };

  const handleOpenDiscovery = async (combo: Combo) => {
    setDiscoveryCombo(combo);
    setDiscoveryError(null);
    setDiscoveryData(null);
    setDiscoveryLoading(true);
    setDiscoveryTab('discover');
    setCompareList([]);
    try {
      const data = await api.getComboDiscovery(combo.id, {
        onlyFree: discoveryOnlyFree,
        minElo: discoveryMinElo !== '' ? Number(discoveryMinElo) : undefined,
        category: discoveryCategory === 'all' ? undefined : discoveryCategory,
        provider: discoveryProvider === 'all' ? undefined : discoveryProvider,
      });
      setDiscoveryData(data);
    } catch (err: any) {
      setDiscoveryError(err.message || 'Failed to discover models');
    } finally {
      setDiscoveryLoading(false);
    }
  };

  const handleRefreshDiscovery = async () => {
    if (!discoveryCombo) return;
    setDiscoveryLoading(true);
    setDiscoveryError(null);
    try {
      const data = await api.getComboDiscovery(discoveryCombo.id, {
        onlyFree: discoveryOnlyFree,
        minElo: discoveryMinElo !== '' ? Number(discoveryMinElo) : undefined,
        category: discoveryCategory === 'all' ? undefined : discoveryCategory,
        provider: discoveryProvider === 'all' ? undefined : discoveryProvider,
      });
      setDiscoveryData(data);
    } catch (err: any) {
      setDiscoveryError(err.message || 'Failed to discover models');
    } finally {
      setDiscoveryLoading(false);
    }
  };

  const handleToggleCompare = (model: DiscoveredModelRecommendation) => {
    setCompareList((prev) => {
      const exists = prev.some((m) => m.provider === model.provider && m.modelId === model.modelId);
      if (exists) {
        return prev.filter((m) => !(m.provider === model.provider && m.modelId === model.modelId));
      }
      if (prev.length >= 3) {
        return [...prev.slice(1), model];
      }
      return [...prev, model];
    });
    setDiscoveryTab('compare');
  };

  const handleAutoAddModels = async (
    comboId: string,
    modelsToAdd?: Array<{ provider: string; modelId: string }>,
    autoTopFree?: boolean,
  ) => {
    setDiscoveryLoading(true);
    setDiscoveryError(null);
    try {
      const res = await api.autoAddComboModels(comboId, {
        models: modelsToAdd,
        autoTopFree,
      });
      setActionSuccessMsg(`Added ${res.addedCount} model(s) to ${stripComboPrefix(res.combo.name)}!`);
      setTimeout(() => setActionSuccessMsg(null), 4000);
      await fetchData();
      if (discoveryCombo) {
        const updated = await api.getComboDiscovery(comboId, {
          onlyFree: discoveryOnlyFree,
          minElo: discoveryMinElo !== '' ? Number(discoveryMinElo) : undefined,
          category: discoveryCategory === 'all' ? undefined : discoveryCategory,
        });
        setDiscoveryData(updated);
      }
    } catch (err: any) {
      setDiscoveryError(err.message || 'Failed to add models');
    } finally {
      setDiscoveryLoading(false);
    }
  };

  const handleRearrangeCombo = async (
    comboId: string,
    criterion: 'highest_benchmark' | 'free_first' | 'pareto_optimal' | 'coding_performance' | 'reasoning_performance',
  ) => {
    if (!criterion) return;
    setRearrangingComboId(comboId);
    try {
      await api.rearrangeComboCandidates(comboId, criterion);
      setActionSuccessMsg(`Successfully rearranged candidates by ${criterion}!`);
      setTimeout(() => setActionSuccessMsg(null), 4000);
      await fetchData();
    } catch (err: any) {
      alert(`Failed to rearrange candidates: ${err.message}`);
    } finally {
      setRearrangingComboId(null);
    }
  };

  useEffect(() => {
    void fetchData();
  }, []);

  // Compute all available providers grouped & sorted (configured first)
  const allProviders = useMemo(() => {
    const map = new Map<
      string,
      { id: string; displayName: string; configured: boolean; accountCount: number }
    >();

    for (const p of presets) {
      const accs = accounts.filter((a) => a.provider === p.id);
      map.set(p.id, {
        id: p.id,
        displayName: p.displayName || p.name || p.id,
        configured: accs.length > 0,
        accountCount: accs.length,
      });
    }

    for (const m of models) {
      if (!map.has(m.provider)) {
        const accs = accounts.filter((a) => a.provider === m.provider);
        map.set(m.provider, {
          id: m.provider,
          displayName: m.provider,
          configured: accs.length > 0,
          accountCount: accs.length,
        });
      }
    }

    for (const a of accounts) {
      if (!map.has(a.provider)) {
        const accs = accounts.filter((x) => x.provider === a.provider);
        map.set(a.provider, {
          id: a.provider,
          displayName: a.provider,
          configured: true,
          accountCount: accs.length,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.configured !== b.configured) return a.configured ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
    });
  }, [presets, models, accounts]);

  // Compute available models for selected provider with search query filter
  const availableModelsForProvider = useMemo(() => {
    if (!pickerProvider) return [];
    const list = models.filter((m) => m.provider === pickerProvider);
    if (!modelSearchQuery.trim()) return list;
    const q = modelSearchQuery.toLowerCase();
    return list.filter(
      (m) =>
        m.displayName.toLowerCase().includes(q) ||
        m.modelId.toLowerCase().includes(q)
    );
  }, [models, pickerProvider, modelSearchQuery]);

  // Compute available accounts for selected provider
  const availableAccountsForProvider = useMemo(() => {
    if (!pickerProvider) return [];
    return accounts.filter((a) => a.provider === pickerProvider);
  }, [accounts, pickerProvider]);

  const moveCandidate = (comboId: string, index: number, direction: 'up' | 'down') => {
    const list = [...(reorderedCandidates[comboId] || [])];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= list.length) return;

    const [item] = list.splice(index, 1);
    if (!item) return;
    list.splice(targetIndex, 0, item);

    setReorderedCandidates((prev) => ({
      ...prev,
      [comboId]: list,
    }));
  };

  const handleSaveReorder = async (comboId: string) => {
    setSavingReorderId(comboId);
    try {
      const candidates = reorderedCandidates[comboId] || [];
      await api.reorderCandidates(comboId, candidates);
      await fetchData();
    } catch (err: any) {
      alert(`Failed to save candidate reorder: ${err.message}`);
    } finally {
      setSavingReorderId(null);
    }
  };

  const handleAddCandidateToDraft = () => {
    const finalModelId = isCustomModel ? customModelId.trim() : pickerModelId.trim();
    if (!pickerProvider || !finalModelId) return;

    setSelectedCandidates((prev) => [
      ...prev,
      {
        provider: pickerProvider,
        modelId: finalModelId,
        group: candidateGroup.trim() || 'main',
        weight: Math.max(1, Math.min(1000, Number(candidateWeight) || 1)),
        accountId: pickerAccountId || null,
      },
    ]);

    // Reset model selection
    setPickerModelId('');
    setCustomModelId('');
    setIsCustomModel(false);
    setPickerAccountId('');
  };

  const handleRemoveCandidateFromDraft = (index: number) => {
    setSelectedCandidates((prev) => prev.filter((_, i) => i !== index));
  };

  const moveDraftCandidate = (index: number, direction: 'up' | 'down') => {
    const list = [...selectedCandidates];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= list.length) return;
    const [item] = list.splice(index, 1);
    if (!item) return;
    list.splice(targetIndex, 0, item);
    setSelectedCandidates(list);
  };

  const handleOpenCreateModal = () => {
    setEditingCombo(null);
    setName('');
    setDescription('');
    setIsEnabled(true);
    setStrategy('fallback');
    setMaxAttempts(3);
    setDeadlineMs(60000);
    setTtftTimeoutMs(15000);
    setAllowFallback(true);
    setSelectedCandidates([]);
    const defaultProv = allProviders.find((p) => p.configured)?.id || (allProviders[0]?.id ?? '');
    setPickerProvider(defaultProv);
    setPickerModelId('');
    setPickerAccountId('');
    setCustomModelId('');
    setIsCustomModel(false);
    setModelSearchQuery('');
    setCandidateGroup('main');
    setCandidateWeight(1);
    setMaxCostPerRequest('');
    setMaxCostPerWindow('');
    setMaxTokensPerRequest('');
    setMaxTokensPerWindow('');
    setWindowSeconds(3600);
    setOnUnknownPrice('block');
    setFormError(null);
    setIsCreateModalOpen(true);
  };

  const handleOpenEditModal = (combo: Combo) => {
    setEditingCombo(combo);
    setName(stripComboPrefix(combo.name));
    setDescription(combo.description || '');
    setIsEnabled(combo.enabled);
    setStrategy(combo.strategy || 'fallback');
    setMaxAttempts(combo.policy.maxAttempts);
    setDeadlineMs(combo.policy.deadlineMs);
    setTtftTimeoutMs(combo.policy.ttftTimeoutMs);
    setAllowFallback(combo.policy.allowFallback);

    const currentList = reorderedCandidates[combo.id] || combo.candidates || [];
    setSelectedCandidates(
      currentList.map((c: any) => ({
        provider: c.provider,
        modelId: c.modelId,
        group: c.group || 'main',
        weight: c.weight || 1,
        accountId: Array.isArray(c.accountAllowlist) && c.accountAllowlist.length > 0 ? c.accountAllowlist[0] : null,
      })),
    );

    const defaultProv = allProviders.find((p) => p.configured)?.id || (allProviders[0]?.id ?? '');
    setPickerProvider(defaultProv);
    setPickerModelId('');
    setPickerAccountId('');
    setCustomModelId('');
    setIsCustomModel(false);
    setModelSearchQuery('');
    setCandidateGroup('main');
    setCandidateWeight(1);

    const budget = combo.budget as any;
    setMaxCostPerRequest(budget?.max_cost_per_request ?? '');
    setMaxCostPerWindow(budget?.max_cost_per_window ?? '');
    setMaxTokensPerRequest(budget?.max_tokens_per_request ?? '');
    setMaxTokensPerWindow(budget?.max_tokens_per_window ?? '');
    setWindowSeconds(budget?.window_seconds ?? 3600);
    setOnUnknownPrice(budget?.on_unknown_price ?? 'block');
    setFormError(null);
    setIsCreateModalOpen(true);
  };

  const handleSaveCombo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError('Combo name is required.');
      return;
    }
    if (selectedCandidates.length === 0) {
      setFormError('Please add at least one candidate model to the combo.');
      return;
    }

    setSaving(true);
    setFormError(null);

    try {
      const hasBudget =
        maxCostPerRequest !== '' ||
        maxCostPerWindow !== '' ||
        maxTokensPerRequest !== '' ||
        maxTokensPerWindow !== '';

      const budgetPayload = hasBudget
        ? {
            max_cost_per_request: maxCostPerRequest !== '' ? Number(maxCostPerRequest) : null,
            max_cost_per_window: maxCostPerWindow !== '' ? Number(maxCostPerWindow) : null,
            max_tokens_per_request: maxTokensPerRequest !== '' ? Number(maxTokensPerRequest) : null,
            max_tokens_per_window: maxTokensPerWindow !== '' ? Number(maxTokensPerWindow) : null,
            window_seconds: windowSeconds || 3600,
            on_unknown_price: onUnknownPrice,
          }
        : null;

      const payload = {
        name: name.trim(),
        description: description.trim() || null,
        enabled: isEnabled,
        strategy,
        budget: budgetPayload,
        policy: {
          maxAttempts,
          deadlineMs,
          ttftTimeoutMs,
          allowFallback,
          requiredCapabilities: ['chat'],
          allowUnknownCapabilities: true,
        },
        candidates: selectedCandidates.map((c) => ({
          provider: c.provider,
          modelId: c.modelId,
          group: c.group || 'main',
          weight: c.weight || 1,
          accountAllowlist: c.accountId ? [c.accountId] : null,
        })),
      };

      if (editingCombo) {
        await api.updateCombo(editingCombo.id, payload as any);
      } else {
        await api.createCombo(payload as any);
      }

      setIsCreateModalOpen(false);
      setEditingCombo(null);
      setName('');
      setDescription('');
      setIsEnabled(true);
      setStrategy('fallback');
      setMaxCostPerRequest('');
      setMaxCostPerWindow('');
      setMaxTokensPerRequest('');
      setMaxTokensPerWindow('');
      setSelectedCandidates([]);
      await fetchData();
    } catch (err: any) {
      setFormError(err.message || (editingCombo ? 'Failed to update combo' : 'Failed to create combo'));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCombo = async (id: string, comboName: string) => {
    if (!confirm(`Are you sure you want to delete combo "${stripComboPrefix(comboName)}"?`)) return;
    try {
      await api.deleteCombo(id);
      setCombos((prev) => prev.filter((c) => c.id !== id));
    } catch (err: any) {
      alert(`Failed to delete combo: ${err.message}`);
    }
  };

  const handleOpenExplain = async (combo: Combo) => {
    setExplainCombo(combo);
    setExplainLoading(true);
    setExplainError(null);
    setExplainResult(null);

    try {
      const res = await api.planCombo(combo.id, {
        task: explainTask || undefined,
        messages: [{ role: 'user', content: explainPrompt }],
      });
      setExplainResult(res);
    } catch (err: any) {
      setExplainError(err.message || 'Failed to generate plan explanation');
    } finally {
      setExplainLoading(false);
    }
  };

  const handleRefreshExplain = async () => {
    if (!explainCombo) return;
    setExplainLoading(true);
    setExplainError(null);
    try {
      const res = await api.planCombo(explainCombo.id, {
        task: explainTask || undefined,
        messages: [{ role: 'user', content: explainPrompt }],
      });
      setExplainResult(res);
    } catch (err: any) {
      setExplainError(err.message || 'Failed to generate plan explanation');
    } finally {
      setExplainLoading(false);
    }
  };

  if (loading) return <LoadingSpinner text="Loading virtual models..." />;
  if (error) return <ErrorState message={error} onRetry={fetchData} />;

  return (
    <div className="page-container tech-grid-bg">
      <div className="page-header">
        <div>
          <h2>Virtual Models & Combos</h2>
          <p className="page-subtitle">
            Smart multi-provider virtual models with deterministic load-balancing, fallback, and routing strategies
          </p>
        </div>
        <button className="btn btn-primary" onClick={handleOpenCreateModal}>
          + Create Virtual Model
        </button>
      </div>

      {actionSuccessMsg && (
        <div
          className="alert alert-success"
          style={{
            marginBottom: '1rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>✓ {actionSuccessMsg}</span>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => setActionSuccessMsg(null)}
          >
            ✕
          </button>
        </div>
      )}

      {combos.length === 0 ? (
        <EmptyState
          title="No virtual models defined"
          message="Create a named combo (e.g. combo/default, combo/weighted or combo/smart) to configure routing across models."
          actionLabel="Create Virtual Model"
          onAction={handleOpenCreateModal}
        />
      ) : (
        <div className="combos-list">
          {combos.map((combo) => {
            const currentCandidates = reorderedCandidates[combo.id] || [];
            const originalCandidates = combo.candidates;
            const hasChangedOrder =
              JSON.stringify(currentCandidates) !==
              JSON.stringify(
                originalCandidates.map((c) => ({
                  provider: c.provider,
                  modelId: c.modelId,
                  group: c.group,
                  weight: c.weight,
                })),
              );

            return (
              <div key={combo.id} className="combo-card">
                <div className="combo-card-header">
                  <div>
                    <div className="combo-title-row">
                      <span className="virtual-badge">Virtual Model</span>
                      <span className="combo-badge">{stripComboPrefix(combo.name)}</span>
                      <span className="strategy-badge">{combo.strategy || 'fallback'}</span>
                      <span
                        className={`status-pill ${combo.enabled ? 'status-healthy' : 'status-disabled'}`}
                      >
                        {combo.enabled ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    {combo.description && <p className="combo-description">{combo.description}</p>}
                  </div>

                  <div className="btn-group" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <button
                      className="btn btn-primary btn-xs"
                      style={{
                        background: 'linear-gradient(135deg, #7c3aed 0%, #4f46e5 100%)',
                        borderColor: '#6d28d9',
                        boxShadow: '0 2px 6px rgba(124, 58, 237, 0.3)',
                      }}
                      onClick={() => handleOpenDiscovery(combo)}
                      title="Scan online catalog for free tier and higher-benchmark models"
                    >
                      ⚡ Discover Models
                    </button>

                    <select
                      className="combo-rearrange-select"
                      disabled={rearrangingComboId === combo.id}
                      defaultValue=""
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val) {
                          void handleRearrangeCombo(combo.id, val as any);
                          e.target.value = '';
                        }
                      }}
                      title="Auto-rearrange candidates according to real-time benchmarks"
                    >
                      <option value="" disabled>
                        {rearrangingComboId === combo.id ? 'Rearranging...' : '📊 Smart Rearrange...'}
                      </option>
                      <option value="highest_benchmark">🏆 Highest Benchmark (Arena Elo)</option>
                      <option value="free_first">⚡ Free Models First, then Benchmark</option>
                      <option value="pareto_optimal">⚖️ Pareto Efficiency (Elo / Cost)</option>
                      <option value="coding_performance">💻 Top Coding (SWE-bench)</option>
                      <option value="reasoning_performance">🧠 Top Reasoning (MMLU-Pro)</option>
                    </select>

                    <button
                      className="btn btn-secondary btn-xs"
                      onClick={() => handleOpenEditModal(combo)}
                      title="Edit combo configuration, strategy, budget, and candidates"
                    >
                      ✏️ Edit
                    </button>
                    <button
                      className="btn btn-secondary btn-xs"
                      onClick={() => handleOpenExplain(combo)}
                      title="Inspect routing sequence and rules with zero upstream calls"
                    >
                      🔍 Plan Preview
                    </button>
                    {hasChangedOrder && (
                      <button
                        className="btn btn-primary btn-xs"
                        onClick={() => handleSaveReorder(combo.id)}
                        disabled={savingReorderId === combo.id}
                      >
                        {savingReorderId === combo.id ? 'Saving...' : '💾 Save Reorder'}
                      </button>
                    )}
                    <button
                      className="btn btn-danger btn-xs"
                      onClick={() => handleDeleteCombo(combo.id, combo.name)}
                    >
                      Delete
                    </button>
                  </div>
                </div>

                <div className="combo-policy-summary">
                  <span>
                    Strategy: <strong>{combo.strategy || 'fallback'}</strong>
                  </span>
                  <span>
                    Attempts: <strong>{combo.policy.maxAttempts}</strong>
                  </span>
                  <span>
                    Deadline: <strong>{(combo.policy.deadlineMs / 1000).toFixed(0)}s</strong>
                  </span>
                  <span>
                    TTFT Timeout: <strong>{(combo.policy.ttftTimeoutMs / 1000).toFixed(0)}s</strong>
                  </span>
                  <span>
                    Fallback: <strong>{combo.policy.allowFallback ? 'Enabled' : 'Disabled'}</strong>
                  </span>
                  {combo.budget && (
                    <span>
                      Budget: <strong>
                        {(combo.budget as any).max_cost_per_request ? `$${(combo.budget as any).max_cost_per_request}/req` : ''}
                        {(combo.budget as any).max_cost_per_window ? ` $${(combo.budget as any).max_cost_per_window}/win` : ''}
                        {(combo.budget as any).max_tokens_per_request ? ` ${(combo.budget as any).max_tokens_per_request} tok/req` : ''}
                      </strong>
                      <span className="badge badge-secondary" style={{ marginLeft: '4px', fontSize: '0.7rem' }}>
                        {(combo.budget as any).on_unknown_price ?? 'block'}
                      </span>
                    </span>
                  )}
                </div>

                {/* Candidate chain */}
                <div className="candidates-list">
                  <h4 className="candidates-title">
                    Configured Candidates ({combo.strategy === 'weighted' ? 'Weighted Rotation' : 'Priority Sequence'})
                  </h4>
                  {currentCandidates.map((cand, idx) => {
                    const rating = getBenchmarkRating(cand.provider, cand.modelId);
                    const foundModel = models.find((m) => m.provider === cand.provider && m.modelId === cand.modelId);
                    const isFree = rating?.isFree ?? (foundModel ? isModelFree(foundModel) : false);
                    return (
                      <div key={`${cand.provider}-${cand.modelId}-${idx}`} className="candidate-row">
                        <span className="candidate-rank">#{idx + 1}</span>
                        <div className="candidate-info">
                          <strong>{cand.provider}</strong>
                          <span className="candidate-model">{cand.modelId}</span>
                          {rating?.arenaElo && (
                            <span
                              className={`badge-benchmark-elo ${rating.arenaElo >= 1340 ? 'elo-elite' : ''}`}
                              title={`LMSYS Arena Elo: ${rating.arenaElo}`}
                            >
                              🏆 {rating.arenaElo} Elo
                            </span>
                          )}
                          {isFree && (
                            <span className="badge-free-model" title="100% Free Tier Available">
                              ⚡ FREE
                            </span>
                          )}
                          {rating?.codingScore && (
                            <span className="candidate-meta-tag" title="SWE-bench / Coding Benchmark">
                              💻 {rating.codingScore}%
                            </span>
                          )}
                          {rating?.reasoningScore && (
                            <span className="candidate-meta-tag" title="MMLU-Pro / Reasoning Benchmark">
                              🧠 {rating.reasoningScore}%
                            </span>
                          )}
                          {cand.group && cand.group !== 'main' && (
                            <span className="candidate-meta-tag">group: {cand.group}</span>
                          )}
                          {cand.weight != null && cand.weight > 1 && (
                            <span className="candidate-meta-tag">weight: {cand.weight}</span>
                          )}
                        </div>
                        <div className="candidate-actions">
                          <button
                            className="btn btn-ghost btn-xs"
                            disabled={idx === 0}
                            onClick={() => moveCandidate(combo.id, idx, 'up')}
                            title="Move candidate up"
                          >
                            ▲
                          </button>
                          <button
                            className="btn btn-ghost btn-xs"
                            disabled={idx === currentCandidates.length - 1}
                            onClick={() => moveCandidate(combo.id, idx, 'down')}
                            title="Move candidate down"
                          >
                            ▼
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Plan Preview / Explain Modal */}
      {explainCombo && (
        <Modal
          title={`Routing Plan Preview — ${stripComboPrefix(explainCombo.name)}`}
          onClose={() => setExplainCombo(null)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-end' }}>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Sample Prompt
                </label>
                <input
                  type="text"
                  className="form-control"
                  value={explainPrompt}
                  onChange={(e) => setExplainPrompt(e.target.value)}
                  placeholder="Enter sample prompt to estimate tokens..."
                />
              </div>
              <div style={{ width: '160px' }}>
                <label style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  Task Hint (x-gateway-task)
                </label>
                <input
                  type="text"
                  className="form-control"
                  value={explainTask}
                  onChange={(e) => setExplainTask(e.target.value)}
                  placeholder="e.g. coding, chat"
                />
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleRefreshExplain}
                disabled={explainLoading}
              >
                {explainLoading ? 'Evaluating...' : 'Simulate'}
              </button>
            </div>

            {explainError && <div className="alert alert-error">{explainError}</div>}

            {explainResult && (
              <>
                <div className="explain-summary-card">
                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Active Strategy</span>
                    <div style={{ fontWeight: 700, color: '#fde68a' }}>{explainResult.strategy}</div>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Estimated Input Tokens</span>
                    <div style={{ fontWeight: 700 }}>~{explainResult.estimatedInputTokens} tokens</div>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Max Upstream Calls</span>
                    <div style={{ fontWeight: 700 }}>{explainResult.worstCaseUpstreamCalls} calls</div>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Estimated Simulation Cost</span>
                    <div style={{ fontWeight: 700, color: '#34d399' }}>$0.00 (Zero I/O)</div>
                  </div>
                </div>

                <div>
                  <h4 style={{ fontSize: '0.85rem', marginBottom: '0.5rem', textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
                    Execution Sequence (Top candidate tried first)
                  </h4>
                  <table className="explain-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Provider</th>
                        <th>Model ID</th>
                        <th>Account</th>
                        <th>Group</th>
                        <th>Weight</th>
                      </tr>
                    </thead>
                    <tbody>
                      {explainResult.orderedCandidates.map((cand: any, idx: number) => (
                        <tr key={idx}>
                          <td><strong>#{idx + 1}</strong></td>
                          <td>{cand.provider}</td>
                          <td><code>{cand.modelId}</code></td>
                          <td>{cand.accountLabel || cand.accountId}</td>
                          <td>{cand.group || 'main'}</td>
                          <td>{cand.weight ?? 1}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {explainResult.excludedTargets && explainResult.excludedTargets.length > 0 && (
                  <div style={{ marginTop: '0.75rem' }}>
                    <h4 style={{ fontSize: '0.85rem', marginBottom: '0.5rem', textTransform: 'uppercase', color: '#f87171' }}>
                      Excluded Targets ({explainResult.excludedTargets.length})
                    </h4>
                    <table className="explain-table">
                      <thead>
                        <tr>
                          <th>Provider</th>
                          <th>Model ID</th>
                          <th>Reason Excluded</th>
                        </tr>
                      </thead>
                      <tbody>
                        {explainResult.excludedTargets.map((exc: any, idx: number) => (
                          <tr key={idx}>
                            <td>{exc.provider}</td>
                            <td><code>{exc.modelId}</code></td>
                            <td style={{ color: '#fca5a5' }}>{exc.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        </Modal>
      )}

      {/* Create / Edit Combo Modal */}
      {isCreateModalOpen && (
        <Modal
          size="xl"
          title={editingCombo ? `Edit Virtual Model (${stripComboPrefix(editingCombo.name)})` : "Create Virtual Model"}
          onClose={() => {
            setIsCreateModalOpen(false);
            setEditingCombo(null);
          }}
        >
          <form onSubmit={handleSaveCombo} className="modal-form">
            {/* Top Row: Name, Description & Status */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(200px, 1fr) minmax(280px, 1.8fr) auto',
                gap: '1rem',
                alignItems: 'flex-start',
                marginBottom: '1rem',
              }}
            >
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-text)', marginBottom: '0.35rem', display: 'block' }}>
                  Virtual Model Name <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>(&lt;name&gt;)</span>
                </label>
                <input
                  type="text"
                  className="form-control"
                  placeholder="e.g. default, reasoning"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>

              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-text)', marginBottom: '0.35rem', display: 'block' }}>
                  Description (Optional)
                </label>
                <input
                  type="text"
                  className="form-control"
                  placeholder="e.g. Fast chat fallback chain (mini -> full)"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              <div style={{ paddingTop: '1.75rem' }}>
                <label
                  className="checkbox-label"
                  style={{
                    fontWeight: 600,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    padding: '0.45rem 0.75rem',
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '6px',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isEnabled}
                    onChange={(e) => setIsEnabled(e.target.checked)}
                  />
                  <span>Active / Enabled</span>
                </label>
              </div>
            </div>

            {/* Routing Strategy & Policy Execution Bar */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(220px, 1.8fr) 90px 130px 130px auto',
                gap: '0.85rem',
                alignItems: 'flex-end',
                marginBottom: '1rem',
                background: 'rgba(255, 255, 255, 0.02)',
                padding: '0.85rem 1rem',
                borderRadius: '8px',
                border: '1px solid rgba(255, 255, 255, 0.06)',
              }}
            >
              <div>
                <label
                  style={{
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    color: '#9ca3af',
                    letterSpacing: '0.05em',
                    textTransform: 'uppercase',
                    marginBottom: '0.35rem',
                    display: 'block',
                  }}
                >
                  Routing Strategy
                </label>
                <select
                  className="form-control"
                  value={strategy}
                  onChange={(e) => setStrategy(e.target.value)}
                >
                  {TIER1_STRATEGIES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  style={{
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    color: '#9ca3af',
                    letterSpacing: '0.05em',
                    textTransform: 'uppercase',
                    marginBottom: '0.35rem',
                    display: 'block',
                  }}
                >
                  Attempts
                </label>
                <input
                  type="number"
                  className="form-control"
                  min="1"
                  max="10"
                  value={maxAttempts}
                  onChange={(e) => setMaxAttempts(Number(e.target.value))}
                />
              </div>

              <div>
                <label
                  style={{
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    color: '#9ca3af',
                    letterSpacing: '0.05em',
                    textTransform: 'uppercase',
                    marginBottom: '0.35rem',
                    display: 'block',
                  }}
                >
                  Deadline (ms)
                </label>
                <input
                  type="number"
                  className="form-control"
                  step="1000"
                  value={deadlineMs}
                  onChange={(e) => setDeadlineMs(Number(e.target.value))}
                />
              </div>

              <div>
                <label
                  style={{
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    color: '#9ca3af',
                    letterSpacing: '0.05em',
                    textTransform: 'uppercase',
                    marginBottom: '0.35rem',
                    display: 'block',
                  }}
                >
                  TTFT (ms)
                </label>
                <input
                  type="number"
                  className="form-control"
                  step="1000"
                  value={ttftTimeoutMs}
                  onChange={(e) => setTtftTimeoutMs(Number(e.target.value))}
                />
              </div>

              <div style={{ paddingBottom: '0.45rem' }}>
                <label
                  className="checkbox-label"
                  style={{
                    fontSize: '0.8rem',
                    whiteSpace: 'nowrap',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={allowFallback}
                    onChange={(e) => setAllowFallback(e.target.checked)}
                  />
                  Allow Fallback
                </label>
              </div>
            </div>

            {/* Pre-Spend Budgets & Guardrails */}
            <details
              style={{
                background: 'rgba(255, 255, 255, 0.015)',
                padding: '0.65rem 0.85rem',
                borderRadius: '8px',
                border: '1px solid rgba(255, 255, 255, 0.05)',
                marginBottom: '1rem',
              }}
            >
              <summary
                style={{
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  color: 'var(--color-text-muted)',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                Pre-Spend Budgets & Rate Limit Guardrails (Optional)
              </summary>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                  gap: '0.75rem',
                  marginTop: '0.75rem',
                }}
              >
                <div>
                  <label className="meta-text" style={{ fontSize: '0.72rem', display: 'block', marginBottom: '0.25rem' }}>
                    Max Cost/Req ($)
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    className="form-control form-control-sm"
                    placeholder="0.05"
                    value={maxCostPerRequest}
                    onChange={(e) => setMaxCostPerRequest(e.target.value ? Number(e.target.value) : '')}
                  />
                </div>
                <div>
                  <label className="meta-text" style={{ fontSize: '0.72rem', display: 'block', marginBottom: '0.25rem' }}>
                    Max Cost/Win ($)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    className="form-control form-control-sm"
                    placeholder="5.00"
                    value={maxCostPerWindow}
                    onChange={(e) => setMaxCostPerWindow(e.target.value ? Number(e.target.value) : '')}
                  />
                </div>
                <div>
                  <label className="meta-text" style={{ fontSize: '0.72rem', display: 'block', marginBottom: '0.25rem' }}>
                    Max Tok/Req
                  </label>
                  <input
                    type="number"
                    className="form-control form-control-sm"
                    placeholder="8192"
                    value={maxTokensPerRequest}
                    onChange={(e) => setMaxTokensPerRequest(e.target.value ? Number(e.target.value) : '')}
                  />
                </div>
                <div>
                  <label className="meta-text" style={{ fontSize: '0.72rem', display: 'block', marginBottom: '0.25rem' }}>
                    Max Tok/Win
                  </label>
                  <input
                    type="number"
                    className="form-control form-control-sm"
                    placeholder="50000"
                    value={maxTokensPerWindow}
                    onChange={(e) => setMaxTokensPerWindow(e.target.value ? Number(e.target.value) : '')}
                  />
                </div>
                <div>
                  <label className="meta-text" style={{ fontSize: '0.72rem', display: 'block', marginBottom: '0.25rem' }}>
                    Window (sec)
                  </label>
                  <input
                    type="number"
                    className="form-control form-control-sm"
                    value={windowSeconds}
                    onChange={(e) => setWindowSeconds(Number(e.target.value))}
                  />
                </div>
                <div>
                  <label className="meta-text" style={{ fontSize: '0.72rem', display: 'block', marginBottom: '0.25rem' }}>
                    Unpriced Action
                  </label>
                  <select
                    className="form-control form-control-sm"
                    value={onUnknownPrice}
                    onChange={(e) => setOnUnknownPrice(e.target.value as any)}
                  >
                    <option value="block">block</option>
                    <option value="allow_and_flag">allow_and_flag</option>
                  </select>
                </div>
              </div>
            </details>

            {/* 3-Step Candidate Picker (1. Provider -> 2. Model -> 3. Account) */}
            <div
              className="form-group"
              style={{
                background: 'rgba(255, 255, 255, 0.02)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: '8px',
                padding: '1rem',
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: '0.85rem',
                  marginBottom: '0.85rem',
                }}
              >
                {/* 1. PROVIDER */}
                <div>
                  <label
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      color: '#9ca3af',
                      letterSpacing: '0.05em',
                      textTransform: 'uppercase',
                      marginBottom: '0.35rem',
                      display: 'block',
                    }}
                  >
                    1. PROVIDER
                  </label>
                  <select
                    className="form-control"
                    value={pickerProvider}
                    onChange={(e) => {
                      setPickerProvider(e.target.value);
                      setPickerModelId('');
                      setCustomModelId('');
                      setIsCustomModel(false);
                      setPickerAccountId('');
                      setModelSearchQuery('');
                    }}
                  >
                    <option value="">Select provider</option>
                    {allProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.configured ? '⚡ ' : ''}{p.displayName} ({p.id}){p.configured ? ` · ${p.accountCount} acct` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 2. MODEL */}
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: '0.35rem',
                    }}
                  >
                    <label
                      style={{
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        color: '#9ca3af',
                        letterSpacing: '0.05em',
                        textTransform: 'uppercase',
                      }}
                    >
                      2. MODEL
                    </label>
                    {pickerProvider && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        style={{ fontSize: '0.7rem', padding: '1px 6px', color: '#a78bfa' }}
                        onClick={() => setIsCustomModel((v) => !v)}
                      >
                        {isCustomModel ? 'Choose from list' : '+ Custom ID'}
                      </button>
                    )}
                  </div>

                  {!pickerProvider ? (
                    <select className="form-control" disabled>
                      <option>Pick provider first</option>
                    </select>
                  ) : isCustomModel ? (
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. meta-llama/llama-3.3-70b-instruct"
                      value={customModelId}
                      onChange={(e) => setCustomModelId(e.target.value)}
                      autoFocus
                    />
                  ) : (
                    <div>
                      <select
                        className="form-control"
                        value={pickerModelId}
                        onChange={(e) => setPickerModelId(e.target.value)}
                      >
                        <option value="">
                          {availableModelsForProvider.length === 0
                            ? 'No models registered (use + Custom ID)'
                            : `Select model (${availableModelsForProvider.length} available)...`}
                        </option>
                        {availableModelsForProvider.map((m) => (
                          <option key={m.id} value={m.modelId}>
                            {m.displayName} ({m.modelId}) {isModelFree(m) ? '· [FREE]' : ''}
                          </option>
                        ))}
                      </select>
                      {models.filter((m) => m.provider === pickerProvider).length > 6 && (
                        <input
                          type="text"
                          className="form-control form-control-sm"
                          placeholder="Search provider models (e.g. free, gemini)..."
                          value={modelSearchQuery}
                          onChange={(e) => setModelSearchQuery(e.target.value)}
                          style={{ marginTop: '0.35rem', fontSize: '0.75rem' }}
                        />
                      )}
                    </div>
                  )}
                </div>

                {/* 3. ACCOUNT */}
                <div>
                  <label
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      color: '#9ca3af',
                      letterSpacing: '0.05em',
                      textTransform: 'uppercase',
                      marginBottom: '0.35rem',
                      display: 'block',
                    }}
                  >
                    3. ACCOUNT
                  </label>
                  <select
                    className="form-control"
                    value={pickerAccountId}
                    onChange={(e) => setPickerAccountId(e.target.value)}
                    disabled={!pickerProvider}
                  >
                    <option value="">Automatically select account at runtime</option>
                    {availableAccountsForProvider.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        Pinned: {acc.label} ({acc.maskedIdentity || acc.id})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Optional Group & Weight controls */}
              <div
                style={{
                  display: 'flex',
                  gap: '0.75rem',
                  marginBottom: '0.85rem',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Group:</span>
                  <input
                    type="text"
                    className="form-control form-control-sm"
                    style={{ width: '100px' }}
                    placeholder="main"
                    value={candidateGroup}
                    onChange={(e) => setCandidateGroup(e.target.value)}
                    title="Target group for smart routing rules (default: main)"
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Weight:</span>
                  <input
                    type="number"
                    className="form-control form-control-sm"
                    style={{ width: '80px' }}
                    min="1"
                    max="1000"
                    placeholder="Weight"
                    value={candidateWeight}
                    onChange={(e) => setCandidateWeight(Number(e.target.value))}
                    title="Weight (1-1000) for weighted round-robin"
                  />
                </div>
              </div>

              {/* PREVIEW BOX & ADD STEP BUTTON */}
              <div
                style={{
                  background: 'rgba(0, 0, 0, 0.25)',
                  border: '1px solid rgba(255, 255, 255, 0.06)',
                  borderRadius: '6px',
                  padding: '0.75rem 1rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '1rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ flex: 1, minWidth: '240px' }}>
                  <div
                    style={{
                      fontSize: '0.7rem',
                      fontWeight: 700,
                      color: '#9ca3af',
                      letterSpacing: '0.05em',
                      marginBottom: '0.25rem',
                    }}
                  >
                    PREVIEW
                  </div>
                  {pickerProvider && (isCustomModel ? customModelId.trim() : pickerModelId) ? (
                    <div
                      style={{
                        fontSize: '0.85rem',
                        color: '#e5e7eb',
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '0.4rem',
                        alignItems: 'center',
                      }}
                    >
                      <span>
                        <strong style={{ textTransform: 'capitalize' }}>{pickerProvider}</strong> /{' '}
                        <code>{isCustomModel ? customModelId.trim() : pickerModelId}</code>
                      </span>
                      {pickerAccountId ? (
                        <span className="candidate-meta-tag" style={{ color: '#93c5fd' }}>
                          Pinned: {accounts.find((a) => a.id === pickerAccountId)?.label || pickerAccountId}
                        </span>
                      ) : (
                        <span className="candidate-meta-tag">Runtime Account Selection</span>
                      )}
                      <span className="candidate-meta-tag">group: {candidateGroup || 'main'}</span>
                      {candidateWeight > 1 && (
                        <span className="candidate-meta-tag">weight: {candidateWeight}</span>
                      )}
                    </div>
                  ) : (
                    <div
                      style={{
                        fontSize: '0.8rem',
                        color: 'var(--color-text-muted)',
                      }}
                    >
                      Preview next step (select provider and model above)
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{
                    background: '#7c3aed',
                    borderColor: '#6d28d9',
                    fontWeight: 600,
                    padding: '0.5rem 1.25rem',
                    whiteSpace: 'nowrap',
                  }}
                  disabled={
                    !pickerProvider ||
                    (!isCustomModel && !pickerModelId) ||
                    (isCustomModel && !customModelId.trim())
                  }
                  onClick={handleAddCandidateToDraft}
                >
                  + Add step
                </button>
              </div>
            </div>

            {/* Configured Candidates List */}
            {selectedCandidates.length > 0 && (
              <div className="draft-candidates" style={{ marginTop: '1rem' }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '0.5rem',
                  }}
                >
                  <span className="draft-label" style={{ fontWeight: 600 }}>
                    Configured Steps ({selectedCandidates.length}):
                  </span>
                  <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                    Evaluated sequentially in priority order
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {selectedCandidates.map((cand, idx) => {
                    const pinnedAcc = cand.accountId
                      ? accounts.find((a) => a.id === cand.accountId)
                      : null;
                    return (
                      <div
                        key={idx}
                        className="draft-candidate-step-card"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '0.65rem 0.85rem',
                          background: 'rgba(255, 255, 255, 0.03)',
                          border: '1px solid rgba(255, 255, 255, 0.08)',
                          borderRadius: '6px',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                          <span
                            style={{
                              color: 'var(--color-text-muted)',
                              fontFamily: 'monospace',
                              fontSize: '0.85rem',
                            }}
                          >
                            ::: {idx + 1}
                          </span>
                          <div>
                            <div style={{ fontWeight: 600, fontSize: '0.875rem', color: '#f3f4f6' }}>
                              <span style={{ textTransform: 'capitalize' }}>{cand.provider}</span> /{' '}
                              <code>{cand.modelId}</code>
                            </div>
                            <div
                              style={{
                                fontSize: '0.75rem',
                                color: 'var(--color-text-muted)',
                                marginTop: '2px',
                                display: 'flex',
                                gap: '0.4rem',
                                alignItems: 'center',
                              }}
                            >
                              {pinnedAcc ? (
                                <span style={{ color: '#93c5fd' }}>
                                  Pinned: {pinnedAcc.label} ({pinnedAcc.maskedIdentity || pinnedAcc.id})
                                </span>
                              ) : (
                                <span>Runtime Account Selection</span>
                              )}
                              <span>·</span>
                              <span>group: {cand.group}</span>
                              {cand.weight > 1 && <span>· weight: {cand.weight}</span>}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            disabled={idx === 0}
                            onClick={() => moveDraftCandidate(idx, 'up')}
                            title="Move Up"
                            style={{ fontSize: '0.85rem', padding: '2px 8px' }}
                          >
                            ▲
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            disabled={idx === selectedCandidates.length - 1}
                            onClick={() => moveDraftCandidate(idx, 'down')}
                            title="Move Down"
                            style={{ fontSize: '0.85rem', padding: '2px 8px' }}
                          >
                            ▼
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs text-danger"
                            onClick={() => handleRemoveCandidateFromDraft(idx)}
                            title="Remove candidate"
                            style={{ fontSize: '0.95rem', padding: '2px 8px', color: '#f87171' }}
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {formError && <div className="alert alert-error">{formError}</div>}

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setIsCreateModalOpen(false);
                  setEditingCombo(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving...' : editingCombo ? 'Save Changes' : 'Create Virtual Model'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Discovery & Benchmark Model Scanner Modal */}
      {discoveryCombo && (
        <Modal
          size="xl"
          title={`Discover Free & Better Models — ${stripComboPrefix(discoveryCombo.name)}`}
          onClose={() => {
            setDiscoveryCombo(null);
            setDiscoveryData(null);
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {/* Stats Header Banner */}
            {discoveryData && (
              <div className="discovery-stats-banner">
                <div className="discovery-stat-item">
                  <span className="discovery-stat-label">Current Candidates</span>
                  <div className="discovery-stat-val">{discoveryData.currentCandidatesCount}</div>
                </div>
                <div className="discovery-stat-item">
                  <span className="discovery-stat-label">Current Avg Arena Elo</span>
                  <div className="discovery-stat-val accent-amber">
                    {discoveryData.currentAvgElo > 0 ? `🏆 ${discoveryData.currentAvgElo} Elo` : 'N/A'}
                  </div>
                </div>
                <div className="discovery-stat-item">
                  <span className="discovery-stat-label">100% Free Models In Combo</span>
                  <div className="discovery-stat-val accent-green">
                    ⚡ {discoveryData.currentFreeCount} Free
                  </div>
                </div>
                <div className="discovery-stat-item">
                  <span className="discovery-stat-label">New Recommendations</span>
                  <div className="discovery-stat-val">
                    {discoveryData.recommendations.filter((r) => !r.alreadyInCombo).length} Available
                  </div>
                </div>
              </div>
            )}

            {/* Filter & Refresh Bar */}
            <div className="discovery-filter-bar">
              <div className="discovery-filter-group">
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    userSelect: 'none',
                    fontWeight: 600,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={discoveryOnlyFree}
                    onChange={(e) => setDiscoveryOnlyFree(e.target.checked)}
                  />
                  <span>⚡ 100% Free Tier Only</span>
                </label>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>Provider:</span>
                  <select
                    className="form-control form-control-sm"
                    value={discoveryProvider}
                    onChange={(e) => setDiscoveryProvider(e.target.value)}
                  >
                    <option value="all">All Configured Providers</option>
                    {configuredProvidersList.map((p) => (
                      <option key={p} value={p}>
                        {p.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>Min Arena Elo:</span>
                  <input
                    type="number"
                    className="form-control form-control-sm"
                    style={{ width: '90px' }}
                    placeholder="e.g. 1250"
                    value={discoveryMinElo}
                    onChange={(e) => setDiscoveryMinElo(e.target.value ? Number(e.target.value) : '')}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>Category:</span>
                  <select
                    className="form-control form-control-sm"
                    value={discoveryCategory}
                    onChange={(e) => setDiscoveryCategory(e.target.value)}
                  >
                    <option value="all">All Disciplines</option>
                    <option value="coding">Coding & Software</option>
                    <option value="reasoning">Hard Reasoning / Math</option>
                    <option value="general">General Chat Flagships</option>
                  </select>
                </div>

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleRefreshDiscovery}
                  disabled={discoveryLoading}
                >
                  {discoveryLoading ? 'Scanning...' : '🔄 Scan Catalog'}
                </button>
              </div>

              {/* 1-Click Batch Add Actions */}
              {discoveryData && (
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {discoveryData.topFreeModels.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{
                        background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
                        borderColor: '#047857',
                        fontWeight: 600,
                      }}
                      disabled={discoveryLoading}
                      onClick={() => handleAutoAddModels(discoveryCombo.id, undefined, true)}
                      title="Auto-add top 100% free models into this combo"
                    >
                      ⚡ 1-Click Add Top Free ({discoveryData.topFreeModels.length})
                    </button>
                  )}
                  {discoveryData.topBenchmarkModels.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{
                        background: 'linear-gradient(135deg, #7c3aed 0%, #6366f1 100%)',
                        borderColor: '#6d28d9',
                        fontWeight: 600,
                      }}
                      disabled={discoveryLoading}
                      onClick={() =>
                        handleAutoAddModels(
                          discoveryCombo.id,
                          discoveryData.topBenchmarkModels.map((m) => ({
                            provider: m.provider,
                            modelId: m.modelId,
                          })),
                        )
                      }
                      title="Auto-add top ranked benchmark models into this combo"
                    >
                      🏆 1-Click Add Top Ranked ({discoveryData.topBenchmarkModels.length})
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* View Mode Tabs: Discover vs Compare */}
            <div style={{ display: 'flex', gap: '0.5rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>
              <button
                type="button"
                className={`btn btn-sm ${discoveryTab === 'discover' ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setDiscoveryTab('discover')}
              >
                🎯 Discovered Models
              </button>
              <button
                type="button"
                className={`btn btn-sm ${discoveryTab === 'compare' ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setDiscoveryTab('compare')}
              >
                ⚖️ Side-by-Side Compare {compareList.length > 0 ? `(${compareList.length})` : ''}
              </button>
            </div>

            {discoveryError && <div className="alert alert-error">{discoveryError}</div>}

            {discoveryLoading && (
              <div style={{ padding: '2rem 0', textAlign: 'center' }}>
                <LoadingSpinner text="Scanning configured providers and benchmark catalog for models..." />
              </div>
            )}

            {!discoveryLoading && discoveryData && discoveryTab === 'discover' && (
              <>
                {discoveryData.recommendations.length === 0 ? (
                  <div
                    style={{
                      textAlign: 'center',
                      padding: '2rem',
                      color: 'var(--color-text-muted)',
                      border: '1px dashed var(--color-border)',
                      borderRadius: '8px',
                    }}
                  >
                    No new models match the current filter criteria for configured providers. Try changing the provider filter or unchecking Free Only.
                  </div>
                ) : (
                  <div className="discovery-recs-list">
                    {discoveryData.recommendations.map((rec, idx) => (
                      <div
                        key={`${rec.provider}-${rec.modelId}-${idx}`}
                        className={`discovery-rec-card ${rec.alreadyInCombo ? 'is-already-in' : ''}`}
                      >
                        <div className="discovery-rec-info">
                          <div className="discovery-rec-header">
                            <span className="discovery-rec-name">{rec.displayName || rec.modelId}</span>
                            <span className="discovery-rec-provider">({rec.provider})</span>
                            <span
                              className={`badge-benchmark-elo ${rec.arenaElo >= 1340 ? 'elo-elite' : ''}`}
                              title="LMSYS Chatbot Arena Elo"
                            >
                              🏆 {rec.arenaElo} Elo
                            </span>
                            {rec.isFree ? (
                              <span className="badge-free-model" title="100% Free">
                                ⚡ 100% FREE
                              </span>
                            ) : rec.priceInputPerMtok != null ? (
                              <span className="badge-pricing-tag">
                                ${rec.priceInputPerMtok.toFixed(2)}/Mtok in
                              </span>
                            ) : null}
                            {rec.codingScore && (
                              <span className="candidate-meta-tag" title="Coding score">
                                💻 {rec.codingScore}% Code
                              </span>
                            )}
                            {rec.reasoningScore && (
                              <span className="candidate-meta-tag" title="Reasoning score">
                                🧠 {rec.reasoningScore}% Reason
                              </span>
                            )}
                          </div>

                          <div className="discovery-rec-reason">
                            💡 <strong>Recommendation:</strong> {rec.reason}
                          </div>

                          {rec.tags && rec.tags.length > 0 && (
                            <div className="discovery-rec-tags">
                              {rec.tags.map((t, tIdx) => (
                                <span key={tIdx} className="discovery-tag">
                                  {t}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ whiteSpace: 'nowrap' }}
                            onClick={() => handleToggleCompare(rec)}
                            title="Compare side-by-side by benchmark, context, and pricing"
                          >
                            {compareList.some((m) => m.provider === rec.provider && m.modelId === rec.modelId) ? '✓ Comparing' : '⚖️ Compare'}
                          </button>

                          {rec.alreadyInCombo ? (
                            <span className="badge-in-combo">✓ Already in Combo</span>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              style={{ whiteSpace: 'nowrap' }}
                              onClick={() =>
                                handleAutoAddModels(discoveryCombo.id, [
                                  { provider: rec.provider, modelId: rec.modelId },
                                ])
                              }
                            >
                              + Add to Combo
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {/* Side-by-Side Model Benchmark Comparison View (like openrouter.ai/compare) */}
            {!discoveryLoading && discoveryTab === 'compare' && (
              <div style={{ minHeight: '320px' }}>
                {compareList.length === 0 ? (
                  <div
                    style={{
                      textAlign: 'center',
                      padding: '3rem 1rem',
                      color: 'var(--color-text-muted)',
                      border: '1px dashed var(--color-border)',
                      borderRadius: '8px',
                    }}
                  >
                    <div style={{ fontSize: '1.75rem', marginBottom: '0.5rem' }}>⚖️</div>
                    <h3 style={{ fontSize: '1.1rem', color: '#f3f4f6', marginBottom: '0.35rem' }}>
                      No Models Selected for Comparison
                    </h3>
                    <p style={{ fontSize: '0.85rem', maxWidth: '480px', margin: '0 auto 1.25rem auto' }}>
                      Click <strong>"⚖️ Compare"</strong> on any model in the Discovered Models tab to compare them side-by-side by LMSYS Arena Elo, coding scores, context length, and pricing.
                    </p>
                    {discoveryData && discoveryData.recommendations.length >= 2 && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setCompareList(discoveryData.recommendations.slice(0, 3));
                        }}
                      >
                        ⚡ Compare Top 3 Discovered Models
                      </button>
                    )}
                  </div>
                ) : (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
                      <span style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                        Comparing <strong>{compareList.length}</strong> models side-by-side:
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs text-danger"
                        onClick={() => setCompareList([])}
                      >
                        Clear Comparison
                      </button>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: `repeat(${compareList.length}, minmax(220px, 1fr))`,
                        gap: '1rem',
                        overflowX: 'auto',
                        paddingBottom: '0.5rem',
                      }}
                    >
                      {compareList.map((m, mIdx) => {
                        const maxElo = Math.max(...compareList.map((x) => x.arenaElo));
                        const isWinner = m.arenaElo === maxElo && compareList.length > 1;

                        return (
                          <div
                            key={mIdx}
                            style={{
                              background: 'var(--color-surface)',
                              border: isWinner ? '2px solid #6366f1' : '1px solid var(--color-border)',
                              borderRadius: '8px',
                              padding: '1.15rem',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '0.85rem',
                              position: 'relative',
                            }}
                          >
                            {isWinner && (
                              <span
                                style={{
                                  position: 'absolute',
                                  top: '-10px',
                                  right: '12px',
                                  background: 'linear-gradient(135deg, #7c3aed, #4f46e5)',
                                  color: '#fff',
                                  fontSize: '0.65rem',
                                  fontWeight: 800,
                                  padding: '2px 8px',
                                  borderRadius: '9999px',
                                  textTransform: 'uppercase',
                                  letterSpacing: '0.05em',
                                }}
                              >
                                Top Benchmark
                              </span>
                            )}

                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                              <div>
                                <div style={{ fontWeight: 700, fontSize: '1rem', color: '#fff' }}>
                                  {m.displayName || m.modelId}
                                </div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'capitalize' }}>
                                  Provider: <strong>{m.provider}</strong>
                                </div>
                              </div>
                              <button
                                type="button"
                                className="btn btn-ghost btn-xs text-danger"
                                onClick={() => handleToggleCompare(m)}
                                title="Remove from comparison"
                              >
                                ✕
                              </button>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '0.65rem' }}>
                              <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>
                                Pricing / Token Cost
                              </span>
                              {m.isFree ? (
                                <span className="badge-free-model" style={{ alignSelf: 'flex-start' }}>
                                  ⚡ 100% FREE ($0)
                                </span>
                              ) : (
                                <div style={{ fontWeight: 600, color: '#fde68a', fontSize: '0.85rem' }}>
                                  ${m.priceInputPerMtok != null ? m.priceInputPerMtok.toFixed(2) : '?'}/Mtok in · ${m.priceOutputPerMtok != null ? m.priceOutputPerMtok.toFixed(2) : '?'}/Mtok out
                                </div>
                              )}
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '0.65rem' }}>
                              <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>
                                LMSYS Arena Elo
                              </span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                <span className={`badge-benchmark-elo ${m.arenaElo >= 1340 ? 'elo-elite' : ''}`}>
                                  🏆 {m.arenaElo} Elo
                                </span>
                              </div>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '0.65rem' }}>
                              <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>
                                Coding Score (SWE-bench)
                              </span>
                              <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>
                                {m.codingScore ? `💻 ${m.codingScore}%` : 'N/A'}
                              </div>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '0.65rem' }}>
                              <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>
                                Reasoning (MMLU-Pro / Math)
                              </span>
                              <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>
                                {m.reasoningScore ? `🧠 ${m.reasoningScore}%` : 'N/A'}
                              </div>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '0.65rem' }}>
                              <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>
                                Context Window
                              </span>
                              <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>
                                {m.contextLength ? `${m.contextLength >= 1000000 ? (m.contextLength / 1000000).toFixed(1) + 'M' : (m.contextLength / 1000).toFixed(0) + 'k'} tokens` : 'N/A'}
                              </div>
                            </div>

                            <div style={{ marginTop: 'auto', paddingTop: '0.75rem' }}>
                              {m.alreadyInCombo ? (
                                <span className="badge-in-combo" style={{ width: '100%', display: 'block', textAlign: 'center' }}>
                                  ✓ Already in Combo
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  style={{ width: '100%' }}
                                  onClick={() => handleAutoAddModels(discoveryCombo.id, [{ provider: m.provider, modelId: m.modelId }])}
                                >
                                  + Add to Combo
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="modal-actions" style={{ marginTop: '0.5rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setDiscoveryCombo(null);
                  setDiscoveryData(null);
                  setCompareList([]);
                }}
              >
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
