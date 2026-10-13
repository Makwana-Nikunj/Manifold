import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { ImportExportModal } from '../components/ImportExportModal.js';
import { NoticesModal } from '../components/NoticesModal.js';
import { OnboardingWizard } from '../components/OnboardingWizard.js';
import { EmptyState, ErrorView, LoadingSpinner } from '../components/StateViews.js';
import type { Notice, ProviderSummaryItem, ProvidersSummaryResponse } from '../types.js';

interface ProvidersPageProps {
  onSelectProvider?: (presetId: string) => void;
  onOpenCommandPalette?: () => void;
  healthOk?: boolean;
}

export function ProvidersPage({ onSelectProvider, onOpenCommandPalette, healthOk = true }: ProvidersPageProps) {
  const [summaryData, setSummaryData] = useState<ProvidersSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Search & Filtering States
  const [providerQuery, setProviderQuery] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [matchingProvidersFromModel, setMatchingProvidersFromModel] = useState<string[] | null>(null);
  const [matchingModelNames, setMatchingModelNames] = useState<Record<string, string[]>>({});
  const [isSearchingModels, setIsSearchingModels] = useState(false);

  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [freeTierOnly, setFreeTierOnly] = useState(false);
  const [selectedCapability, setSelectedCapability] = useState<'all' | 'chat' | 'embeddings'>('all');
  const [viewMode, setViewMode] = useState<'all' | 'configured' | 'compact'>('all');

  // Modals
  const [wizardOpen, setWizardOpen] = useState(false);
  const [importExportOpen, setImportExportOpen] = useState(false);
  const [activeNotices, setActiveNotices] = useState<{ name: string; notices: Notice[] } | null>(null);

  // Per-card testing states
  const [testingPresetIds, setTestingPresetIds] = useState<Record<string, boolean>>({});

  // Bounded Test All Run State (§4.7)
  const [testRun, setTestRun] = useState<{
    id: string;
    status: 'running' | 'completed' | 'cancelled';
    total: number;
    completed: number;
  } | null>(null);

  const testPollRef = useRef<NodeJS.Timeout | null>(null);

  // Load summary data
  const loadSummary = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const data = await api.getProvidersSummary();
      setSummaryData(data);
    } catch (err: any) {
      setError(err.message || 'Failed to load providers summary');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  // Debounced server-side model search (§4.2)
  useEffect(() => {
    if (!modelQuery.trim() || modelQuery.trim().length < 2) {
      setMatchingProvidersFromModel(null);
      setMatchingModelNames({});
      setIsSearchingModels(false);
      return;
    }

    setIsSearchingModels(true);
    const timeout = setTimeout(async () => {
      try {
        const res = await api.searchModels(modelQuery.trim());
        setMatchingProvidersFromModel(res.matchingProviders || []);

        const nameMap: Record<string, string[]> = {};
        for (const m of res.models || []) {
          if (!nameMap[m.provider]) nameMap[m.provider] = [];
          nameMap[m.provider]!.push(m.modelId);
        }
        setMatchingModelNames(nameMap);
      } catch {
        // Fallback
      } finally {
        setIsSearchingModels(false);
      }
    }, 250);

    return () => clearTimeout(timeout);
  }, [modelQuery]);

  // Poll active Test All run
  useEffect(() => {
    if (!testRun || testRun.status !== 'running') {
      if (testPollRef.current) clearInterval(testPollRef.current);
      return;
    }

    testPollRef.current = setInterval(async () => {
      try {
        const status = await api.getTestRun(testRun.id);
        setTestRun(status);
        if (status.status !== 'running') {
          if (testPollRef.current) clearInterval(testPollRef.current);
          void loadSummary();
        }
      } catch {
        if (testPollRef.current) clearInterval(testPollRef.current);
      }
    }, 1000);

    return () => {
      if (testPollRef.current) clearInterval(testPollRef.current);
    };
  }, [testRun, loadSummary]);

  // Handle start Test All
  const handleStartTestAll = async (category?: string) => {
    try {
      const res = await api.testAllProviders({ category });
      setTestRun({
        id: res.runId,
        status: 'running',
        total: res.total,
        completed: 0,
      });
    } catch (err: any) {
      alert(`Failed to start Test All: ${err.message}`);
    }
  };

  // Handle cancel Test All
  const handleCancelTestAll = async () => {
    if (!testRun) return;
    try {
      await api.cancelTestRun(testRun.id);
      setTestRun((prev) => (prev ? { ...prev, status: 'cancelled' } : null));
    } catch (err: any) {
      alert(`Failed to cancel test run: ${err.message}`);
    }
  };

  // Handle single provider test
  const handleTestProvider = async (e: React.MouseEvent, provider: ProviderSummaryItem) => {
    e.stopPropagation();
    setTestingPresetIds((prev) => ({ ...prev, [provider.id]: true }));
    try {
      const res = await api.testAllProviders({ providerIds: [provider.id] });
      setTestRun({
        id: res.runId,
        status: 'running',
        total: res.total,
        completed: 0,
      });
    } catch (err: any) {
      alert(`Test failed: ${err.message}`);
    } finally {
      setTestingPresetIds((prev) => ({ ...prev, [provider.id]: false }));
    }
  };

  // Handle toggle provider connections
  const handleToggleProvider = async (e: React.MouseEvent, provider: ProviderSummaryItem) => {
    e.stopPropagation();
    if (provider.connectionCount === 0) return;

    try {
      const allAccounts = await api.getProviders();
      const accountsForProvider = allAccounts.filter((a) => a.provider === provider.id);
      const targetState = !provider.enabled;

      await api.bulkAccountsAction(
        targetState ? 'enable' : 'disable',
        accountsForProvider.map((a) => a.id),
      );

      void loadSummary();
    } catch (err: any) {
      alert(`Failed to toggle provider: ${err.message}`);
    }
  };

  // Filter providers
  const filteredProviders = useMemo(() => {
    if (!summaryData) return [];

    return summaryData.providers.filter((p) => {
      // 1. Client-side provider search
      if (providerQuery.trim()) {
        const q = providerQuery.toLowerCase().trim();
        const matchesName = p.displayName.toLowerCase().includes(q) || p.name.toLowerCase().includes(q);
        const matchesId = p.id.toLowerCase().includes(q);
        const matchesTag = p.tags?.some((t) => t.toLowerCase().includes(q));
        if (!matchesName && !matchesId && !matchesTag) return false;
      }

      // 2. Server-side model search
      if (matchingProvidersFromModel !== null) {
        if (!matchingProvidersFromModel.includes(p.id)) return false;
      }

      // 3. Category filter
      if (selectedCategory !== 'all' && p.category !== selectedCategory) {
        return false;
      }

      // 4. Free tier filter
      if (freeTierOnly && !p.tags?.includes('free_tier')) {
        return false;
      }

      // 5. Capability filter
      if (selectedCapability !== 'all' && !p.endpoints?.includes(selectedCapability)) {
        return false;
      }

      // 6. View Mode
      if (viewMode === 'configured' && p.connectionCount === 0) {
        return false;
      }

      return true;
    });
  }, [
    summaryData,
    providerQuery,
    matchingProvidersFromModel,
    selectedCategory,
    freeTierOnly,
    selectedCapability,
    viewMode,
  ]);

  // Group into fixed section order (§4.1): API Key, OAuth, Cloud, Compatible, Local
  const sections = useMemo(() => {
    const fixedOrder = ['api_key', 'oauth', 'cloud', 'compatible', 'local'];
    if (!summaryData) return [];

    return fixedOrder
      .map((catKey) => {
        const catMeta = summaryData.categories[catKey] || {
          label: catKey,
          description: '',
          order: 99,
        };
        const items = filteredProviders.filter((p) => p.category === catKey);
        const totalInCategory = summaryData.stats.categoryCounts[catKey]?.total || 0;
        const configuredInCategory = summaryData.stats.categoryCounts[catKey]?.configured || 0;

        return {
          key: catKey,
          meta: catMeta,
          items,
          total: totalInCategory,
          configured: configuredInCategory,
        };
      })
      .filter((s) => s.items.length > 0 || (selectedCategory === s.key && s.total > 0));
  }, [filteredProviders, summaryData, selectedCategory]);

  if (loading && !summaryData) {
    return <LoadingSpinner text="Loading provider catalog and connections..." />;
  }

  if (error && !summaryData) {
    return <ErrorView message={error} onRetry={() => void loadSummary()} />;
  }

  const stats = summaryData?.stats || {
    totalPresets: 0,
    configuredPresets: 0,
    categoryCounts: {},
    tagCounts: {},
  };

  return (
    <div className="providers-page" style={{ paddingBottom: '60px' }}>
      {/* 1. Header Toolbar */}
      <div className="page-header" style={{ marginBottom: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h1 style={{ margin: 0, fontSize: '24px', fontWeight: 700 }}>Providers</h1>
              <span style={{ color: 'var(--text-muted)', fontSize: '14px' }}>· Manage your AI provider connections</span>
              <span className={`status-dot ${healthOk ? 'status-dot-ok' : 'status-dot-warning'}`} title={healthOk ? 'Gateway Healthy' : 'Gateway Config Stale'} />
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>
              Dashboard &gt; Providers
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onOpenCommandPalette}
              style={{ fontSize: '13px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
            >
              <kbd style={{ padding: '2px 6px', background: 'var(--surface-sunken)', borderRadius: '4px', fontSize: '11px' }}>Ctrl+K</kbd> Quick Nav
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setWizardOpen(true)}
              style={{ fontSize: '13px' }}
            >
              ⚡ Onboarding Wizard
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setImportExportOpen(true)}
              style={{ fontSize: '13px' }}
            >
              ⇄ Import / Export
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleStartTestAll()}
              style={{ fontSize: '13px' }}
            >
              ▶ Test All
            </button>
          </div>
        </div>
      </div>

      {/* 2. Dual Search & View Toggles Toolbar */}
      <div className="toolbar-container" style={{ background: 'var(--surface-card)', padding: '16px', borderRadius: '8px', border: '1px solid var(--border-color)', marginBottom: '20px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px', marginBottom: '14px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
              Provider Search
            </label>
            <input
              type="text"
              className="form-control"
              placeholder="🔍 Search providers by name or slug..."
              value={providerQuery}
              onChange={(e) => setProviderQuery(e.target.value)}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
              Model Search (Server-side 250ms)
            </label>
            <div style={{ position: 'relative' }}>
              <input
                type="text"
                className="form-control"
                placeholder="🔍 Search by model name (e.g. gpt-4o, claude-3-5, llama)..."
                value={modelQuery}
                onChange={(e) => setModelQuery(e.target.value)}
              />
              {isSearchingModels && (
                <span style={{ position: 'absolute', right: '10px', top: '8px', fontSize: '11px', color: 'var(--text-muted)' }}>
                  Searching...
                </span>
              )}
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
              View Mode
            </label>
            <div className="button-group" style={{ display: 'flex', gap: '4px' }}>
              {(['all', 'configured', 'compact'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`btn ${viewMode === mode ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ textTransform: 'capitalize', flex: 1, fontSize: '13px' }}
                  onClick={() => setViewMode(mode)}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Category Chips with Configured/Total Counts (§4.1, §4.2) */}
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' }}>
          <button
            type="button"
            className={`chip ${selectedCategory === 'all' && !freeTierOnly ? 'chip-active' : ''}`}
            onClick={() => {
              setSelectedCategory('all');
              setFreeTierOnly(false);
            }}
          >
            Total ({stats.configuredPresets}/{stats.totalPresets})
          </button>

          {Object.entries(summaryData?.categories || {}).map(([catKey, cat]) => {
            const cCount = stats.categoryCounts[catKey]?.configured || 0;
            const tCount = stats.categoryCounts[catKey]?.total || 0;
            const isActive = selectedCategory === catKey;

            return (
              <button
                key={catKey}
                type="button"
                className={`chip ${isActive ? 'chip-active' : ''}`}
                onClick={() => {
                  setSelectedCategory(isActive ? 'all' : catKey);
                }}
              >
                {cat.label} ({cCount}/{tCount})
              </button>
            );
          })}

          <button
            type="button"
            className={`chip ${freeTierOnly ? 'chip-active' : ''}`}
            onClick={() => setFreeTierOnly(!freeTierOnly)}
          >
            🌱 Free Tier ({stats.tagCounts?.free_tier?.configured || 0}/{stats.tagCounts?.free_tier?.total || 0})
          </button>
        </div>

        {/* Capability Filter Row with Unsupported Visibly Disabled (Rule R-52) */}
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', paddingTop: '8px', borderTop: '1px solid var(--border-color)', fontSize: '12px' }}>
          <span style={{ fontWeight: 600, color: 'var(--text-muted)', marginRight: '4px' }}>CAPABILITY:</span>
          <button
            type="button"
            className={`btn btn-xs ${selectedCapability === 'all' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setSelectedCapability('all')}
          >
            All
          </button>
          <button
            type="button"
            className={`btn btn-xs ${selectedCapability === 'chat' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setSelectedCapability('chat')}
          >
            Chat
          </button>
          <button
            type="button"
            className={`btn btn-xs ${selectedCapability === 'embeddings' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setSelectedCapability('embeddings')}
          >
            Embedding
          </button>

          {/* Unsupported capabilities (§4.1, R-52): Visibly disabled */}
          <button type="button" className="btn btn-xs btn-secondary" disabled title="Image generation is not supported yet by this gateway">
            Image ✕
          </button>
          <button type="button" className="btn btn-xs btn-secondary" disabled title="Video generation is not supported yet by this gateway">
            Video ✕
          </button>
          <button type="button" className="btn btn-xs btn-secondary" disabled title="Music generation is not supported yet by this gateway">
            Music ✕
          </button>
          <button type="button" className="btn btn-xs btn-secondary" disabled title="Text to speech is not supported yet by this gateway">
            TTS ✕
          </button>
          <button type="button" className="btn btn-xs btn-secondary" disabled title="Speech to text is not supported yet by this gateway">
            STT ✕
          </button>
        </div>
      </div>

      {/* 3. Bounded Test All Banner (§4.7, Rule R-49) */}
      {testRun && (
        <div
          style={{
            background: 'var(--surface-sunken)',
            border: '1px solid var(--primary-color, #3b82f6)',
            borderRadius: '8px',
            padding: '12px 16px',
            marginBottom: '20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div>
            <div style={{ fontWeight: 600, fontSize: '14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>Test All Status:</span>
              <span
                style={{
                  color:
                    testRun.status === 'completed'
                      ? 'var(--success-color, #10b981)'
                      : testRun.status === 'cancelled'
                      ? 'var(--error-color, #ef4444)'
                      : 'var(--primary-color, #3b82f6)',
                  textTransform: 'capitalize',
                }}
              >
                {testRun.status}
              </span>
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
              Tested {testRun.completed} of {testRun.total} active connection(s) (Concurrency limit: 3, timeout: 10s).
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '120px',
                height: '8px',
                background: 'var(--border-color)',
                borderRadius: '4px',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${testRun.total > 0 ? (testRun.completed / testRun.total) * 100 : 0}%`,
                  height: '100%',
                  background: 'var(--primary-color, #3b82f6)',
                  transition: 'width 0.3s ease',
                }}
              />
            </div>

            {testRun.status === 'running' && (
              <button type="button" className="btn btn-xs btn-secondary" onClick={() => void handleCancelTestAll()}>
                Cancel
              </button>
            )}
            {testRun.status !== 'running' && (
              <button type="button" className="btn btn-xs btn-secondary" onClick={() => setTestRun(null)}>
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {/* 4. Categorized Sections & 4-Column Grid */}
      {sections.length === 0 ? (
        <EmptyState
          title="No Providers Found"
          message="No providers matched your current search and filter criteria."
          actionLabel="Clear Filters"
          onAction={() => {
            setProviderQuery('');
            setModelQuery('');
            setSelectedCategory('all');
            setFreeTierOnly(false);
            setSelectedCapability('all');
            setViewMode('all');
          }}
        />
      ) : (
        sections.map((section) => (
          <section key={section.key} style={{ marginBottom: '32px' }}>
            {/* Section Header (§4.4) */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '12px', borderBottom: '1px solid var(--border-color)', paddingBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>{section.meta.label}</h2>
                  <span className="badge">
                    {section.configured} / {section.total}
                  </span>
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
                  {section.meta.description}
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className="btn btn-xs btn-secondary"
                  disabled={section.configured === 0}
                  onClick={() => void handleStartTestAll(section.key)}
                >
                  Test Section ({section.configured})
                </button>
              </div>
            </div>

            {/* Provider Grid (4 columns wide, compact or normal cards) */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  viewMode === 'compact'
                    ? 'repeat(auto-fill, minmax(280px, 1fr))'
                    : 'repeat(auto-fill, minmax(260px, 1fr))',
                gap: '12px',
              }}
            >
              {section.items.map((provider) => {
                const isTesting = Boolean(testingPresetIds[provider.id]);
                const matchingModels = matchingModelNames[provider.id] || [];
                const isConfigured = provider.connectionCount > 0;
                const isDimmed = isConfigured && !provider.enabled;

                if (viewMode === 'compact') {
                  return (
                    <div
                      key={provider.id}
                      onClick={() => onSelectProvider?.(provider.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '10px 14px',
                        background: 'var(--surface-card)',
                        border: '1px solid var(--border-color)',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        opacity: isDimmed ? 0.6 : 1,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <div
                          style={{
                            width: '28px',
                            height: '28px',
                            borderRadius: '4px',
                            background: 'var(--primary-color, #3b82f6)',
                            color: '#fff',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontWeight: 700,
                            fontSize: '11px',
                          }}
                        >
                          {provider.displayName.slice(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <div style={{ fontWeight: 600, fontSize: '13px' }}>{provider.displayName}</div>
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            {provider.connectionCount === 0 ? 'No connections' : `${provider.connectionCount} Conn.`}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span
                          className={`status-dot ${
                            !isConfigured
                              ? 'status-dot-neutral'
                              : isDimmed
                              ? 'status-dot-disabled'
                              : provider.status === 'healthy' || provider.status === 'connected'
                              ? 'status-dot-ok'
                              : 'status-dot-error'
                          }`}
                        />
                        <button
                          type="button"
                          className="btn btn-xs btn-secondary"
                          onClick={(e) => void handleTestProvider(e, provider)}
                          disabled={!isConfigured || isTesting}
                        >
                          {isTesting ? '...' : '▶'}
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={provider.id}
                    onClick={() => onSelectProvider?.(provider.id)}
                    className="provider-card"
                    style={{
                      background: 'var(--surface-card)',
                      border: `1px solid ${
                        provider.status === 'error' || provider.status === 'auth_failed'
                          ? 'var(--error-color, #ef4444)'
                          : 'var(--border-color)'
                      }`,
                      borderRadius: '8px',
                      padding: '14px',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      opacity: isDimmed ? 0.6 : 1,
                      transition: 'transform 0.15s ease, box-shadow 0.15s ease',
                    }}
                  >
                    <div>
                      {/* Card Header: Icon, Name, Notices (ⓘ), Tags */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <div
                            style={{
                              width: '32px',
                              height: '32px',
                              borderRadius: '6px',
                              background: 'var(--primary-color, #3b82f6)',
                              color: '#fff',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              fontWeight: 700,
                              fontSize: '12px',
                            }}
                          >
                            {provider.displayName.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div style={{ fontWeight: 600, fontSize: '14px', lineHeight: 1.2 }}>
                              {provider.displayName}
                            </div>
                            <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                              {provider.id}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                          {provider.readiness === 'terms_blocked' && (
                            <span
                              className="badge"
                              style={{
                                fontSize: '10px',
                                background: 'rgba(239, 68, 68, 0.2)',
                                color: 'var(--error-color, #ef4444)',
                                border: '1px solid var(--error-color, #ef4444)',
                              }}
                              title="Provider is blocked by terms of service (Rule R-68)"
                            >
                              Terms Blocked
                            </span>
                          )}
                          {provider.tags?.includes('free_tier') && (
                            <span
                              style={{
                                width: '8px',
                                height: '8px',
                                borderRadius: '50%',
                                background: 'var(--success-color, #10b981)',
                                display: 'inline-block',
                              }}
                              title="Reported free tier"
                            />
                          )}
                          {provider.notices && provider.notices.length > 0 && (
                            <button
                              type="button"
                              className="btn-icon"
                              style={{ padding: '2px', fontSize: '13px' }}
                              title="Data policy and notices"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveNotices({ name: provider.displayName, notices: provider.notices });
                              }}
                            >
                              ⓘ
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Capabilities Badges */}
                      <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginBottom: '8px' }}>
                        {provider.endpoints.map((ep) => (
                          <span key={ep} className="badge badge-info" style={{ fontSize: '10px' }}>
                            {ep === 'chat' ? 'Chat' : 'Embedding'}
                          </span>
                        ))}
                      </div>

                      {/* Matching Models from Search */}
                      {matchingModels.length > 0 && (
                        <div style={{ marginBottom: '8px', fontSize: '11px', color: 'var(--primary-color, #3b82f6)' }}>
                          Matches: {matchingModels.slice(0, 2).join(', ')}
                          {matchingModels.length > 2 ? ` +${matchingModels.length - 2}` : ''}
                        </div>
                      )}
                    </div>

                    {/* Card Footer: Status & Actions */}
                    <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '10px', marginTop: '10px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                        <span
                          className={`status-pill ${
                            !isConfigured
                              ? 'status-neutral'
                              : isDimmed
                              ? 'status-disabled'
                              : provider.status === 'healthy' || provider.status === 'connected'
                              ? 'status-ok'
                              : provider.status === 'error' || provider.status === 'auth_failed'
                              ? 'status-error'
                              : 'status-warning'
                          }`}
                          style={{ fontSize: '11px' }}
                        >
                          {!isConfigured
                            ? 'No connections'
                            : isDimmed
                            ? 'Disabled'
                            : `${provider.connectionCount} Connected`}
                        </span>

                        <label
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', cursor: isConfigured ? 'pointer' : 'not-allowed', opacity: isConfigured ? 1 : 0.4 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={provider.enabled && isConfigured}
                            disabled={!isConfigured}
                            onChange={(e) => void handleToggleProvider(e as any, provider)}
                          />
                          Toggle
                        </label>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
                        <button
                          type="button"
                          className="btn btn-xs btn-secondary"
                          disabled={!isConfigured || isTesting}
                          onClick={(e) => void handleTestProvider(e, provider)}
                          style={{ fontSize: '11px' }}
                        >
                          {isTesting ? 'Testing...' : '▶ Test'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))
      )}

      {/* 5. Modals */}
      {wizardOpen && (
        <OnboardingWizard
          isOpen={wizardOpen}
          onClose={() => setWizardOpen(false)}
          onComplete={(presetId) => {
            setWizardOpen(false);
            void loadSummary();
            onSelectProvider?.(presetId);
          }}
        />
      )}

      {importExportOpen && (
        <ImportExportModal
          isOpen={importExportOpen}
          onClose={() => setImportExportOpen(false)}
          onSuccess={() => {
            setImportExportOpen(false);
            void loadSummary();
          }}
        />
      )}

      {activeNotices && (
        <NoticesModal
          isOpen={Boolean(activeNotices)}
          providerName={activeNotices.name}
          notices={activeNotices.notices}
          onClose={() => setActiveNotices(null)}
        />
      )}
    </div>
  );
}
