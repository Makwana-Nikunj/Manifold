import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { GatewayModel, ProviderAccount, ProviderPreset } from '../types.js';

// Provider SVGs and Brand Avatars
function ProviderIcon({ provider }: { provider: string }) {
  const p = provider.toLowerCase();

  if (p.includes('openai')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" color="#10a37f">
        <path d="M22.28 9.37a5.99 5.99 0 0 0-.52-4.9 6.06 6.06 0 0 0-6.52-2.85A6.06 6.06 0 0 0 10.6 0a6.04 6.04 0 0 0-5.74 4.15 6.07 6.07 0 0 0-4.11 2.97 6.03 6.03 0 0 0 .73 7.02 5.99 5.99 0 0 0 .52 4.9 6.06 6.06 0 0 0 6.52 2.85A6.06 6.06 0 0 0 13.4 24a6.04 6.04 0 0 0 5.74-4.15 6.07 6.07 0 0 0 4.11-2.97 6.03 6.03 0 0 0-.97-7.51zM13.4 22.46c-1.35 0-2.61-.48-3.6-1.28l.19-.11 4.58-2.65a.8.8 0 0 0 .4-.7v-6.47l1.94 1.12v5.7a4.43 4.43 0 0 1-3.51 4.39zm-8.86-4.14a4.42 4.42 0 0 1-.6-4.38l.19.11 4.58 2.65c.25.14.4.42.4.7v6.47L7.17 22.7a4.43 4.43 0 0 1-2.63-4.38zm-1.87-9.52c.48-1.26 1.45-2.26 2.7-2.8l-.19.33v5.29c0 .29.15.56.4.7l5.6 3.23-1.94 1.12-4.94-2.85a4.44 4.44 0 0 1-1.63-4.02zm14.8 3.51l-5.6-3.23 1.94-1.12 4.94 2.85a4.43 4.43 0 0 1 1.63 4.02 4.42 4.42 0 0 1-2.7 2.8l.19-.33v-5.29a.8.8 0 0 0-.4-.7zm2.46-2.95l-.19-.11-4.58-2.65a.8.8 0 0 0-.4-.7V.43l1.94 1.12v5.7a4.43 4.43 0 0 1 3.23 4.11zm-9.33-7.8c1.35 0 2.61.48 3.6 1.28l-.19.11-4.58 2.65a.8.8 0 0 0-.4.7v6.47l-1.94-1.12v-5.7a4.43 4.43 0 0 1 3.51-4.39zm-.67 7.42l2.67 1.54v3.08l-2.67 1.54-2.67-1.54v-3.08l2.67-1.54z" />
      </svg>
    );
  }
  if (p.includes('anthropic') || p.includes('claude')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" color="#d97706">
        <path d="M13.83 2h3.91L24 22h-3.91l-1.85-5.24H9.76L7.91 22H4l6.26-17.76H6.35L7.05 2h6.78zm1.96 11.63l-2.04-5.78-2.04 5.78h4.08z" />
      </svg>
    );
  }
  if (p.includes('gemini') || p.includes('google')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" color="#3b82f6">
        <path d="M12 0c.3 6.6 5.4 11.7 12 12-6.6.3-11.7 5.4-12 12-.3-6.6-5.4-11.7-12-12 6.6-.3 11.7-5.4 12-12z" />
      </svg>
    );
  }
  if (p.includes('groq')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" color="#f97316">
        <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
      </svg>
    );
  }
  if (p.includes('deepseek')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" color="#0284c7">
        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" fill="none" />
        <path d="M8 14s1.5 2 4 2 4-2 4-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <circle cx="9" cy="10" r="1.5" />
        <circle cx="15" cy="10" r="1.5" />
      </svg>
    );
  }
  if (p.includes('openrouter')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" color="#8b5cf6">
        <path d="M12 2l8 8-8 8-8-8 8-8zm0 4.5L7.5 11 12 15.5 16.5 11 12 6.5z" />
      </svg>
    );
  }
  if (p.includes('mistral')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" color="#ea580c">
        <rect x="2" y="4" width="4" height="16" />
        <rect x="10" y="4" width="4" height="16" />
        <rect x="18" y="4" width="4" height="16" />
        <rect x="6" y="8" width="4" height="4" />
        <rect x="14" y="8" width="4" height="4" />
      </svg>
    );
  }
  if (p.includes('ollama') || p.includes('local')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" color="#14b8a6">
        <path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6zm2 14h12v2H6v-2z" />
      </svg>
    );
  }

  // Default generic provider icon
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
      <line x1="12" y1="22.08" x2="12" y2="12" />
    </svg>
  );
}

export function ProvidersPage() {
  const [providers, setProviders] = useState<ProviderAccount[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [models, setModels] = useState<GatewayModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters & View Mode
  const [searchQuery, setSearchQuery] = useState('');
  const [modelSearchQuery, setModelSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'all' | 'configured' | 'cloud' | 'local' | 'compatible'>('all');
  const [selectedCapability, setSelectedCapability] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'compact'>('grid');

  // Test feedback
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<
    Record<string, { status: string; latencyMs: number; error?: string }>
  >({});

  // Inline model custom input
  const [customModelInputs, setCustomModelInputs] = useState<Record<string, string>>({});
  const [togglingModel, setTogglingModel] = useState<string | null>(null);

  // Modal State
  const [activeModalPreset, setActiveModalPreset] = useState<ProviderPreset | null>(null);
  const [editingAccount, setEditingAccount] = useState<ProviderAccount | null>(null);
  const [modalLabel, setModalLabel] = useState('');
  const [modalApiKey, setModalApiKey] = useState('');
  const [modalPriority, setModalPriority] = useState(0);
  const [modalSelectedModels, setModalSelectedModels] = useState<string[]>([]);
  const [modalCustomModel, setModalCustomModel] = useState('');
  const [savingModal, setSavingModal] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [provList, presetList, modelList] = await Promise.all([
        api.getProviders(),
        api.getPresets(),
        api.getModels(),
      ]);
      setProviders(provList);
      setPresets(presetList);
      setModels(modelList);
    } catch (err: any) {
      setError(err.message || 'Failed to load provider accounts');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData();
  }, []);

  // Map of configured accounts by provider preset ID
  const configuredAccountsByProvider = useMemo(() => {
    const map = new Map<string, ProviderAccount>();
    for (const acc of providers) {
      map.set(acc.provider, acc);
    }
    return map;
  }, [providers]);

  // Map of enabled models by provider preset ID
  const modelsByProvider = useMemo(() => {
    const map = new Map<string, GatewayModel[]>();
    for (const m of models) {
      const list = map.get(m.provider) || [];
      list.push(m);
      map.set(m.provider, list);
    }
    return map;
  }, [models]);

  // Filtered presets
  const filteredPresets = useMemo(() => {
    return presets.filter((p) => {
      const isConfigured = configuredAccountsByProvider.has(p.id);

      // Category filter
      if (selectedCategory === 'configured' && !isConfigured) return false;
      if (selectedCategory === 'cloud' && p.category !== 'cloud') return false;
      if (selectedCategory === 'local' && p.category !== 'local') return false;
      if (selectedCategory === 'compatible' && p.category !== 'compatible') return false;

      // Provider search
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase().trim();
        const matchesName = p.displayName.toLowerCase().includes(query) || p.id.toLowerCase().includes(query);
        const matchesDesc = (p.description || '').toLowerCase().includes(query);
        if (!matchesName && !matchesDesc) return false;
      }

      // Model search
      if (modelSearchQuery.trim()) {
        const mQuery = modelSearchQuery.toLowerCase().trim();
        const suggestedMatch = (p.suggestedModels || []).some((m) => m.toLowerCase().includes(mQuery));
        const registeredMatch = (modelsByProvider.get(p.id) || []).some((m) =>
          m.modelId.toLowerCase().includes(mQuery),
        );
        if (!suggestedMatch && !registeredMatch) return false;
      }

      // Capability filter
      if (selectedCapability !== 'all') {
        const providerModels = modelsByProvider.get(p.id) || [];
        if (selectedCapability === 'chat') {
          const hasChat = p.supports?.chat || providerModels.some((m) => m.capabilities.chat);
          if (!hasChat && !p.suggestedModels?.length) return false;
        }
        if (selectedCapability === 'vision') {
          const hasVision = p.supports?.vision || providerModels.some((m) => m.capabilities.vision);
          if (!hasVision) return false;
        }
        if (selectedCapability === 'tools') {
          const hasTools = p.supports?.tools || providerModels.some((m) => m.capabilities.tools);
          if (!hasTools) return false;
        }
      }

      return true;
    });
  }, [presets, configuredAccountsByProvider, modelsByProvider, selectedCategory, searchQuery, modelSearchQuery, selectedCapability]);

  // Stats calculation
  const totalPresets = presets.length;
  const totalConfigured = providers.length;
  const totalCloud = presets.filter((p) => p.category === 'cloud').length;
  const totalLocal = presets.filter((p) => p.category === 'local').length;
  const totalCompatible = presets.filter((p) => p.category === 'compatible').length;

  // Toggle account active status
  const handleToggleAccount = async (acc: ProviderAccount) => {
    try {
      await api.updateProvider(acc.id, { enabled: !acc.enabled });
      setProviders((prev) =>
        prev.map((p) => (p.id === acc.id ? { ...p, enabled: !p.enabled } : p)),
      );
    } catch (err: any) {
      alert(`Failed to update provider status: ${err.message}`);
    }
  };

  // Test provider connection
  const handleTest = async (accountId: string) => {
    setTestingId(accountId);
    try {
      const res = await api.testProvider(accountId);
      setTestResult((prev) => ({ ...prev, [accountId]: res }));
      setProviders((prev) =>
        prev.map((p) =>
          p.id === accountId
            ? { ...p, status: res.status, lastCheckedAt: new Date().toISOString() }
            : p,
        ),
      );
    } catch (err: any) {
      setTestResult((prev) => ({
        ...prev,
        [accountId]: { status: 'error', latencyMs: 0, error: err.message },
      }));
    } finally {
      setTestingId(null);
    }
  };

  // Delete provider account
  const handleDelete = async (accountId: string) => {
    if (!confirm('Are you sure you want to remove this provider connection?')) return;
    try {
      await api.deleteProvider(accountId);
      setProviders((prev) => prev.filter((p) => p.id !== accountId));
    } catch (err: any) {
      alert(`Failed to delete provider: ${err.message}`);
    }
  };

  // Toggle or add a model under a provider
  const handleToggleModel = async (providerId: string, modelId: string, shouldEnable: boolean) => {
    const canonicalId = `${providerId}/${modelId}`;
    setTogglingModel(canonicalId);

    try {
      const existing = models.find((m) => m.provider === providerId && m.modelId === modelId);

      if (existing) {
        // Update enablement
        const updated = await api.updateModel(existing.id, { enabled: shouldEnable });
        setModels((prev) => prev.map((m) => (m.id === existing.id ? updated : m)));
      } else if (shouldEnable) {
        // Register new model
        const created = await api.createModel({
          provider: providerId,
          modelId,
          displayName: modelId,
          capabilities: { chat: true, stream: true, tools: true, vision: true },
          enabled: true,
        });
        setModels((prev) => [...prev, created]);
      }
    } catch (err: any) {
      alert(`Failed to update model "${modelId}": ${err.message}`);
    } finally {
      setTogglingModel(null);
    }
  };

  // Select all suggested models for a provider
  const handleSelectAllModels = async (preset: ProviderPreset) => {
    const suggested = preset.suggestedModels || [];
    for (const mId of suggested) {
      const existing = models.find((m) => m.provider === preset.id && m.modelId === mId);
      if (!existing) {
        await handleToggleModel(preset.id, mId, true);
      } else if (!existing.enabled) {
        await handleToggleModel(preset.id, mId, true);
      }
    }
  };

  // Clear all models for a provider
  const handleClearAllModels = async (preset: ProviderPreset) => {
    const providerModels = models.filter((m) => m.provider === preset.id && m.enabled);
    for (const m of providerModels) {
      await handleToggleModel(preset.id, m.modelId, false);
    }
  };

  // Add custom model under a provider
  const handleAddCustomModel = async (providerId: string) => {
    const customId = (customModelInputs[providerId] || '').trim();
    if (!customId) return;

    await handleToggleModel(providerId, customId, true);
    setCustomModelInputs((prev) => ({ ...prev, [providerId]: '' }));
  };

  // Open modal for connecting or editing a provider
  const openConfigureModal = (preset: ProviderPreset, existingAccount?: ProviderAccount) => {
    setActiveModalPreset(preset);
    setEditingAccount(existingAccount || null);
    setModalLabel(existingAccount ? existingAccount.label : `${preset.displayName} Connection`);
    setModalApiKey('');
    setModalPriority(existingAccount ? existingAccount.priority : 1);

    // Initial selected models: currently enabled models or suggested models
    const existingEnabled = (modelsByProvider.get(preset.id) || [])
      .filter((m) => m.enabled)
      .map((m) => m.modelId);

    if (existingEnabled.length > 0) {
      setModalSelectedModels(existingEnabled);
    } else {
      setModalSelectedModels(preset.suggestedModels || []);
    }

    setModalCustomModel('');
    setModalError(null);
  };

  // Save from Configure Modal
  const handleSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalPreset) return;

    if (!editingAccount && !modalApiKey.trim()) {
      setModalError('API key is required to connect this provider.');
      return;
    }

    setSavingModal(true);
    setModalError(null);

    try {
      if (editingAccount) {
        // Update existing account
        const updatePayload: Record<string, any> = {
          label: modalLabel,
          priority: modalPriority,
        };
        if (modalApiKey.trim()) {
          updatePayload['apiKey'] = modalApiKey.trim();
        }
        await api.updateProvider(editingAccount.id, updatePayload);
      } else {
        // Create new account
        await api.createProvider({
          provider: activeModalPreset.id,
          label: modalLabel,
          apiKey: modalApiKey.trim(),
          priority: modalPriority,
          enabled: true,
        });
      }

      // Synchronize selected models
      const suggestedAndSelected = Array.from(
        new Set([...(activeModalPreset.suggestedModels || []), ...modalSelectedModels]),
      );

      for (const mId of suggestedAndSelected) {
        const isSelected = modalSelectedModels.includes(mId);
        const existing = models.find((m) => m.provider === activeModalPreset.id && m.modelId === mId);

        if (existing) {
          if (existing.enabled !== isSelected) {
            await api.updateModel(existing.id, { enabled: isSelected });
          }
        } else if (isSelected) {
          await api.createModel({
            provider: activeModalPreset.id,
            modelId: mId,
            displayName: mId,
            capabilities: { chat: true, stream: true, tools: true, vision: true },
            enabled: true,
          });
        }
      }

      setActiveModalPreset(null);
      await fetchData();
    } catch (err: any) {
      setModalError(err.message || 'Failed to save provider connection');
    } finally {
      setSavingModal(false);
    }
  };

  if (loading) return <LoadingSpinner text="Loading AI provider connections..." />;
  if (error) return <ErrorState message={error} onRetry={fetchData} />;

  return (
    <div className="page-container tech-grid-bg">
      {/* Breadcrumb nav */}
      <div className="breadcrumb-bar">
        <span className="breadcrumb-link">Dashboard</span>
        <span className="breadcrumb-separator">/</span>
        <span className="breadcrumb-current">Providers</span>
      </div>

      {/* Page Header */}
      <div className="page-header" style={{ marginBottom: '1.25rem' }}>
        <div>
          <h2>Providers</h2>
          <p className="page-subtitle">Manage your AI provider connections and configure active models</p>
        </div>
        <div className="actions-buttons-group">
          <button
            className="btn btn-primary"
            onClick={() => {
              const customPreset = presets.find((p) => p.id === 'custom') || presets[0];
              if (customPreset) openConfigureModal(customPreset);
            }}
          >
            + Add Custom Provider
          </button>
        </div>
      </div>

      {/* Top Stats Pills Bar */}
      <div className="stats-pills-bar">
        <div
          className={`stat-pill stat-pill-red ${selectedCategory === 'all' ? 'active' : ''}`}
          onClick={() => setSelectedCategory('all')}
        >
          <span>Total</span>
          <span className="stat-pill-badge">{totalPresets}</span>
        </div>
        <div
          className={`stat-pill stat-pill-green ${selectedCategory === 'configured' ? 'active' : ''}`}
          onClick={() => setSelectedCategory('configured')}
        >
          <span>Configured</span>
          <span className="stat-pill-badge">{totalConfigured}/{totalPresets}</span>
        </div>
        <div
          className={`stat-pill stat-pill-blue ${selectedCategory === 'cloud' ? 'active' : ''}`}
          onClick={() => setSelectedCategory('cloud')}
        >
          <span>Cloud API</span>
          <span className="stat-pill-badge">{totalCloud}</span>
        </div>
        <div
          className={`stat-pill stat-pill-cyan ${selectedCategory === 'local' ? 'active' : ''}`}
          onClick={() => setSelectedCategory('local')}
        >
          <span>Local / Self-Hosted</span>
          <span className="stat-pill-badge">{totalLocal}</span>
        </div>
        <div
          className={`stat-pill stat-pill-purple ${selectedCategory === 'compatible' ? 'active' : ''}`}
          onClick={() => setSelectedCategory('compatible')}
        >
          <span>Compatible</span>
          <span className="stat-pill-badge">{totalCompatible}</span>
        </div>
      </div>

      {/* Control & Filter Bar */}
      <div className="catalog-controls">
        <div className="controls-row-main">
          <div className="search-inputs-group">
            <div className="search-box-wrapper">
              <span className="search-box-icon">🔍</span>
              <input
                type="text"
                className="search-box-input"
                placeholder="Search Providers (OpenAI, Anthropic, Groq...)"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <div className="search-box-wrapper">
              <span className="search-box-icon">⚡</span>
              <input
                type="text"
                className="search-box-input"
                placeholder="Search by model (gpt-4o, claude-3-5, llama-3.3...)"
                value={modelSearchQuery}
                onChange={(e) => setModelSearchQuery(e.target.value)}
              />
            </div>
          </div>

          <div className="actions-buttons-group">
            <div className="view-mode-toggle">
              <button
                className={`view-mode-btn ${selectedCategory === 'all' ? 'active' : ''}`}
                onClick={() => setSelectedCategory('all')}
              >
                All
              </button>
              <button
                className={`view-mode-btn ${selectedCategory === 'configured' ? 'active' : ''}`}
                onClick={() => setSelectedCategory('configured')}
              >
                Configured
              </button>
              <button
                className={`view-mode-btn ${viewMode === 'compact' ? 'active' : ''}`}
                onClick={() => setViewMode(viewMode === 'compact' ? 'grid' : 'compact')}
              >
                Compact
              </button>
            </div>
          </div>
        </div>

        {/* Capability Filter Chips */}
        <div className="capability-chips-row">
          <span className="capability-filter-label">Capabilities:</span>
          {['all', 'chat', 'vision', 'tools'].map((cap) => (
            <button
              key={cap}
              className={`cap-chip ${selectedCapability === cap ? 'active' : ''}`}
              onClick={() => setSelectedCapability(cap)}
            >
              {cap.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {/* Catalog Grid */}
      {filteredPresets.length === 0 ? (
        <EmptyState
          title="No providers match your search"
          message="Try adjusting your filter criteria or search query to find providers."
          actionLabel="Clear Filters"
          onAction={() => {
            setSearchQuery('');
            setModelSearchQuery('');
            setSelectedCategory('all');
            setSelectedCapability('all');
          }}
        />
      ) : (
        <div className={`provider-grid ${viewMode === 'compact' ? 'compact' : ''}`}>
          {filteredPresets.map((preset) => {
            const account = configuredAccountsByProvider.get(preset.id);
            const isConfigured = !!account;
            const isEnabled = isConfigured && account.enabled;
            const test = account ? testResult[account.id] : undefined;

            // Merge suggested models + registered models for this provider
            const registeredList = modelsByProvider.get(preset.id) || [];
            const registeredMap = new Map<string, GatewayModel>();
            for (const rm of registeredList) {
              registeredMap.set(rm.modelId, rm);
            }

            const allModelIds = Array.from(
              new Set([...(preset.suggestedModels || []), ...registeredList.map((m) => m.modelId)]),
            );

            const activeModelsCount = allModelIds.filter((mId) => {
              const reg = registeredMap.get(mId);
              return reg ? reg.enabled : false;
            }).length;

            return (
              <div
                key={preset.id}
                className={`provider-card ${isConfigured ? 'configured' : ''}`}
              >
                {/* Card Top / Header */}
                <div className="provider-card-top">
                  <div className="provider-card-identity">
                    <div className="provider-avatar">
                      <ProviderIcon provider={preset.id} />
                    </div>
                    <div className="provider-info-block">
                      <div className="provider-title-row">
                        <span className="provider-name">{preset.displayName}</span>
                        <span className="provider-category-tag">{preset.category || 'cloud'}</span>
                      </div>
                      <span className="provider-desc">
                        {preset.description || preset.baseUrl}
                      </span>
                      {/* Verified Capabilities & Rate Limit Scope */}
                      <div className="provider-badge-pills">
                        {preset.supports?.chat && <span className="provider-cap-tag">✓ Chat</span>}
                        {preset.supports?.stream && <span className="provider-cap-tag">✓ Stream</span>}
                        {preset.supports?.tools && <span className="provider-cap-tag">✓ Tools</span>}
                        {preset.supports?.vision && <span className="provider-cap-tag">✓ Vision</span>}
                        {preset.supports?.jsonMode && <span className="provider-cap-tag">✓ JSON</span>}
                        {preset.rateLimitScope && (
                          <span
                            className="provider-scope-pill"
                            title={
                              preset.rateLimitScope === 'account_model'
                                ? 'Cooldowns are isolated per model'
                                : 'Cooldowns affect the entire account'
                            }
                          >
                            {preset.rateLimitScope === 'account_model'
                              ? 'Model Cooldown'
                              : 'Account Cooldown'}
                          </span>
                        )}
                      </div>
                      {/* Data Policy Note */}
                      {preset.dataPolicyNote && (
                        <div
                          className="provider-policy-pill"
                          title="Data Retention & Policy Note"
                        >
                          <span>🛡️</span>
                          <span>{preset.dataPolicyNote}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Switch Toggle */}
                  <div className="provider-status-row">
                    {isConfigured ? (
                      <label className="switch-toggle" title={isEnabled ? 'Enabled' : 'Disabled'}>
                        <input
                          type="checkbox"
                          checked={isEnabled}
                          onChange={() => handleToggleAccount(account)}
                        />
                        <span className="switch-slider"></span>
                      </label>
                    ) : (
                      <button
                        className="btn btn-secondary btn-xs"
                        onClick={() => openConfigureModal(preset)}
                      >
                        Connect
                      </button>
                    )}
                  </div>
                </div>

                {/* Card Middle: Status & Actions */}
                <div className="provider-card-actions">
                  <div className="provider-status-badges">
                    {isConfigured ? (
                      <span className={`conn-status-badge ${isEnabled ? 'connected' : 'disabled'}`}>
                        <span className="status-dot"></span>
                        {isEnabled ? '1 Connected' : 'Disabled'}
                      </span>
                    ) : (
                      <span className="conn-status-badge unconfigured">
                        No connections
                      </span>
                    )}
                  </div>

                  <div className="card-action-btns">
                    {isConfigured && (
                      <>
                        {test && (
                          <span
                            className={`latency-indicator ${test.status === 'healthy' ? '' : 'error'}`}
                          >
                            {test.status === 'healthy' ? `✓ ${test.latencyMs}ms` : `✗ Err`}
                          </span>
                        )}
                        <button
                          className="btn btn-secondary btn-xs"
                          onClick={() => handleTest(account.id)}
                          disabled={testingId === account.id}
                        >
                          {testingId === account.id ? 'Testing...' : '▶ Test'}
                        </button>
                      </>
                    )}
                    <button
                      className="btn btn-ghost btn-xs"
                      onClick={() => openConfigureModal(preset, account)}
                      title="Configure Connection & Models"
                    >
                      ⚙
                    </button>
                    {isConfigured && (
                      <button
                        className="btn btn-ghost btn-xs text-danger"
                        onClick={() => handleDelete(account.id)}
                        title="Delete connection"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>

                {/* Card Bottom: Interactive Model Selector (Under Provider) */}
                <div className="provider-models-panel">
                  <div className="models-panel-header">
                    <span className="models-panel-title">
                      Models
                      <span className="models-active-counter">
                        {activeModelsCount} / {allModelIds.length} active
                      </span>
                    </span>
                    <div className="models-quick-links">
                      <button
                        type="button"
                        className="models-quick-link-btn"
                        onClick={() => handleSelectAllModels(preset)}
                      >
                        Select All
                      </button>
                      <span>•</span>
                      <button
                        type="button"
                        className="models-quick-link-btn"
                        onClick={() => handleClearAllModels(preset)}
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {/* Model Chips (Toggle on/off with single click) */}
                  <div className="model-chips-container">
                    {allModelIds.map((mId) => {
                      const reg = registeredMap.get(mId);
                      const isModelActive = reg ? reg.enabled : false;
                      const canonicalId = `${preset.id}/${mId}`;
                      const isToggling = togglingModel === canonicalId;

                      return (
                        <div
                          key={mId}
                          className={`model-chip ${isModelActive ? 'active' : 'inactive'}`}
                          onClick={() => handleToggleModel(preset.id, mId, !isModelActive)}
                          title={isModelActive ? 'Click to disable model' : 'Click to enable model'}
                        >
                          <span className="chip-icon">
                            {isToggling ? '⏳' : isModelActive ? '✓' : '+'}
                          </span>
                          <span>{mId}</span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Add Custom Model Inline Input */}
                  <form
                    className="custom-model-inline-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleAddCustomModel(preset.id);
                    }}
                  >
                    <input
                      type="text"
                      className="custom-model-input"
                      placeholder={`Add model to ${preset.displayName}...`}
                      value={customModelInputs[preset.id] || ''}
                      onChange={(e) =>
                        setCustomModelInputs({
                          ...customModelInputs,
                          [preset.id]: e.target.value,
                        })
                      }
                    />
                    <button
                      type="submit"
                      className="btn btn-secondary btn-xs custom-model-add-btn"
                      disabled={!(customModelInputs[preset.id] || '').trim()}
                    >
                      + Add
                    </button>
                  </form>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Configure Provider Modal */}
      {activeModalPreset && (
        <Modal
          title={`${editingAccount ? 'Edit' : 'Connect'} ${activeModalPreset.displayName}`}
          onClose={() => setActiveModalPreset(null)}
        >
          <form onSubmit={handleSaveModal} className="modal-form">
            {activeModalPreset.dataPolicyNote && (
              <div className="provider-policy-pill" style={{ marginBottom: '1rem', padding: '0.4rem 0.6rem' }}>
                <span>🛡️</span>
                <span><strong>Data Policy:</strong> {activeModalPreset.dataPolicyNote}</span>
              </div>
            )}
            <div className="form-group">
              <label>Account Label</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. Primary Production, Fast Inference"
                value={modalLabel}
                onChange={(e) => setModalLabel(e.target.value)}
                required
              />
            </div>

            <div className="form-group">
              <label>API Key / Secret</label>
              <input
                type="password"
                className="form-control"
                placeholder={editingAccount ? '(Leave blank to retain current encrypted key)' : 'sk-...'}
                value={modalApiKey}
                onChange={(e) => setModalApiKey(e.target.value)}
                required={!editingAccount}
              />
              <span className="form-help">
                Encrypted at rest using AES-256-GCM. Never shown again or logged.
              </span>
            </div>

            <div className="form-row">
              <div className="form-group">
                <label>Priority (Higher = Preferred in failovers)</label>
                <input
                  type="number"
                  className="form-control"
                  value={modalPriority}
                  onChange={(e) => setModalPriority(parseInt(e.target.value, 10) || 0)}
                />
              </div>
              <div className="form-group">
                <label>Provider Endpoint</label>
                <input
                  type="text"
                  className="form-control"
                  value={activeModalPreset.baseUrl}
                  disabled
                />
              </div>
            </div>

            {/* Select Models Checklist inside Modal */}
            <div className="form-group" style={{ marginTop: '0.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                <label style={{ margin: 0 }}>Select Models to Enable for this Provider:</label>
                <div style={{ display: 'flex', gap: '0.5rem', fontSize: '0.75rem' }}>
                  <button
                    type="button"
                    className="models-quick-link-btn"
                    onClick={() => setModalSelectedModels(activeModalPreset.suggestedModels || [])}
                  >
                    Select All
                  </button>
                  <span>•</span>
                  <button
                    type="button"
                    className="models-quick-link-btn"
                    onClick={() => setModalSelectedModels([])}
                  >
                    Clear All
                  </button>
                </div>
              </div>

              <div className="modal-models-list">
                {Array.from(
                  new Set([
                    ...(activeModalPreset.suggestedModels || []),
                    ...modalSelectedModels,
                  ]),
                ).map((mId) => {
                  const isChecked = modalSelectedModels.includes(mId);
                  return (
                    <div key={mId} className="modal-model-item">
                      <label className="modal-model-label">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setModalSelectedModels([...modalSelectedModels, mId]);
                            } else {
                              setModalSelectedModels(modalSelectedModels.filter((id) => id !== mId));
                            }
                          }}
                        />
                        <span>{mId}</span>
                      </label>
                    </div>
                  );
                })}
              </div>

              {/* Add extra model into modal */}
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
                <input
                  type="text"
                  className="form-control"
                  style={{ fontSize: '0.8rem', padding: '0.4rem 0.6rem' }}
                  placeholder="Add custom model identifier (e.g. gpt-4o-mini-2024-07-18)..."
                  value={modalCustomModel}
                  onChange={(e) => setModalCustomModel(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={!modalCustomModel.trim()}
                  onClick={() => {
                    const id = modalCustomModel.trim();
                    if (id && !modalSelectedModels.includes(id)) {
                      setModalSelectedModels([...modalSelectedModels, id]);
                      setModalCustomModel('');
                    }
                  }}
                >
                  Add
                </button>
              </div>
            </div>

            {modalError && <div className="alert alert-error">{modalError}</div>}

            <div className="modal-actions" style={{ marginTop: '1.25rem' }}>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setActiveModalPreset(null)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={savingModal}>
                {savingModal ? 'Saving Connection...' : 'Save & Enable'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
