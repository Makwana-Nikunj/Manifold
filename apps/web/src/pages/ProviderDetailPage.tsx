import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { NoticesModal } from '../components/NoticesModal.js';
import { OAuthConnectModal } from '../components/OAuthConnectModal.js';
import { EmptyState, ErrorView, LoadingSpinner } from '../components/StateViews.js';
import type {
  GatewayModel,
  ProviderAccount,
  ProviderPreset,
} from '../types.js';

interface ProviderDetailPageProps {
  presetId: string;
  onBack: () => void;
}

export function isModelFree(m: {
  modelId?: string | null;
  displayName?: string | null;
  priceInputPerMtok?: number | null;
  priceOutputPerMtok?: number | null;
}): boolean {
  if (m.priceInputPerMtok === 0 && (m.priceOutputPerMtok === 0 || m.priceOutputPerMtok == null)) {
    return true;
  }
  const id = (m.modelId || '').toLowerCase();
  if (
    id.endsWith(':free') ||
    id.includes(':free') ||
    id.includes('/free') ||
    id.endsWith('/free') ||
    id.includes('-free') ||
    id.endsWith('-free') ||
    id.includes('_free') ||
    id === 'free' ||
    /\bfree\b/.test(id)
  ) {
    return true;
  }
  const name = (m.displayName || '').toLowerCase();
  if (
    name.endsWith(':free') ||
    name.includes(':free') ||
    name.includes('(free)') ||
    name.includes('[free]') ||
    /\bfree\b/.test(name)
  ) {
    return true;
  }
  return false;
}

export function ProviderDetailPage({ presetId, onBack }: ProviderDetailPageProps) {
  const [preset, setPreset] = useState<ProviderPreset | null>(null);
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [models, setModels] = useState<GatewayModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Settings
  const [settings, setSettings] = useState<{
    autoFetchModels: boolean;
    autoSyncModels: boolean;
    autoHideFailedModels: boolean;
  }>({
    autoFetchModels: false,
    autoSyncModels: false,
    autoHideFailedModels: false,
  });

  // Modals & Dialogs
  const [showNoticesModal, setShowNoticesModal] = useState(false);
  const [showAddAccountModal, setShowAddAccountModal] = useState(false);
  const [showOAuthModal, setShowOAuthModal] = useState(false);
  const [reconnectOAuthAccountId, setReconnectOAuthAccountId] = useState<string | undefined>(undefined);
  const [editingAccount, setEditingAccount] = useState<ProviderAccount | null>(null);
  const [compatibilityModel, setCompatibilityModel] = useState<GatewayModel | null>(null);
  const [importDiff, setImportDiff] = useState<{
    discoveredTotal: number;
    newModels: string[];
    existingModels: string[];
    missingFromRemote: string[];
  } | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  // Connections Filtering & Selection
  const [accountSearch, setAccountSearch] = useState('');
  const [accountStatusFilter, setAccountStatusFilter] = useState<string>('all');
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [testingAccountIds, setTestingAccountIds] = useState<Record<string, boolean>>({});

  // Models Filtering
  const [modelFilterText, setModelFilterText] = useState('');
  const [modelVisibilityFilter, setModelVisibilityFilter] = useState<'all' | 'visible' | 'hidden'>('all');
  const [modelPriceFilter, setModelPriceFilter] = useState<'all' | 'free' | 'paid'>('all');
  const [freeFirst, setFreeFirst] = useState(false);
  const [testingModelIds, setTestingModelIds] = useState<Record<string, boolean>>({});
  const [testingAllModels, setTestingAllModels] = useState(false);

  // Custom Model Form
  const [customModelId, setCustomModelId] = useState('');
  const [customDisplayName, setCustomDisplayName] = useState('');
  const [customVision, setCustomVision] = useState(false);
  const [customEndpoints, setCustomEndpoints] = useState<Array<'chat' | 'embeddings'>>(['chat']);
  const [customError, setCustomError] = useState<string | null>(null);
  const [isAddingCustom, setIsAddingCustom] = useState(false);

  // Playground state
  const [playgroundModel, setPlaygroundModel] = useState<string>('');
  const [messages, setMessages] = useState<Array<{ role: string; content: string }>>([]);
  const [userInput, setUserInput] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('You are a helpful assistant.');
  const [playgroundRunning, setPlaygroundRunning] = useState(false);
  const [lastPlaygroundMeta, setLastPlaygroundMeta] = useState<{
    latencyMs?: number;
    tokensIn?: number;
    tokensOut?: number;
    provider?: string;
    model?: string;
  } | null>(null);
  const [costWarningAcknowledged, setCostWarningAcknowledged] = useState(false);

  // Load all data
  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const [presetsList, allAccounts, allModels] = await Promise.all([
        api.getPresets(),
        api.getProviders(),
        api.getModels(),
      ]);

      const foundPreset = presetsList.find((p) => p.id === presetId);
      if (!foundPreset) {
        setError(`Provider preset "${presetId}" not found.`);
        return;
      }
      setPreset(foundPreset);

      const presetAccounts = allAccounts
        .filter((a) => a.provider === presetId)
        .sort((a, b) => a.priority - b.priority);
      setAccounts(presetAccounts);

      const presetModels = allModels.filter((m) => m.provider === presetId);
      setModels(presetModels);

      // Try load settings
      try {
        const s = await api.getProviderSettings(presetId);
        setSettings({
          autoFetchModels: s.autoFetchModels,
          autoSyncModels: s.autoSyncModels,
          autoHideFailedModels: s.autoHideFailedModels,
        });
      } catch {
        // Defaults
      }

      if (presetModels.length > 0 && !playgroundModel) {
        const firstVisible = presetModels.find((m) => m.visible !== false) || presetModels[0];
        if (firstVisible) {
          setPlaygroundModel(firstVisible.modelId);
        }
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load provider details.');
    } finally {
      setLoading(false);
    }
  }, [presetId, playgroundModel]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  // Priority Reorder Handler
  const handleMovePriority = async (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= accounts.length) return;

    const newAccounts = [...accounts];
    const [moved] = newAccounts.splice(index, 1);
    if (moved) {
      newAccounts.splice(targetIndex, 0, moved);
    }

    // Optimistic UI update
    setAccounts(newAccounts);

    try {
      const ids = newAccounts.map((a) => a.id);
      const updated = await api.reorderAccounts(presetId, ids);
      setAccounts(updated);
    } catch (err: any) {
      alert(`Failed to save priority order: ${err.message}`);
      void fetchData();
    }
  };

  // Retest Single Account
  const handleTestAccount = async (accountId: string) => {
    setTestingAccountIds((prev) => ({ ...prev, [accountId]: true }));
    try {
      const res = await api.testProvider(accountId);
      // Update account status locally
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === accountId
            ? {
                ...a,
                status: res.status,
                lastTestStatus: res.status,
                lastTestAt: new Date().toISOString(),
                lastErrorCategory: res.error || null,
              }
            : a,
        ),
      );
    } catch (err: any) {
      alert(`Test failed: ${err.message}`);
    } finally {
      setTestingAccountIds((prev) => ({ ...prev, [accountId]: false }));
    }
  };

  // Toggle Account Enable
  const handleToggleAccount = async (account: ProviderAccount) => {
    try {
      const updated = await api.updateProvider(account.id, {
        enabled: !account.enabled,
      });
      setAccounts((prev) => prev.map((a) => (a.id === account.id ? updated : a)));
    } catch (err: any) {
      alert(`Failed to toggle account: ${err.message}`);
    }
  };

  // Delete Account
  const handleDeleteAccount = async (accountId: string) => {
    if (!confirm('Are you sure you want to delete this connection?')) return;
    try {
      await api.deleteProvider(accountId);
      setAccounts((prev) => prev.filter((a) => a.id !== accountId));
      setSelectedAccountIds((prev) => prev.filter((id) => id !== accountId));
    } catch (err: any) {
      alert(`Failed to delete account: ${err.message}`);
    }
  };

  // Bulk Account Actions
  const handleBulkAction = async (action: 'enable' | 'disable' | 'retest' | 'delete') => {
    if (selectedAccountIds.length === 0) return;
    if (action === 'delete' && !confirm(`Delete ${selectedAccountIds.length} connection(s)?`)) return;

    try {
      await api.bulkAccountsAction(action, selectedAccountIds);
      setSelectedAccountIds([]);
      void fetchData();
    } catch (err: any) {
      alert(`Bulk action failed: ${err.message}`);
    }
  };

  // Toggle Settings
  const handleToggleSetting = async (key: 'autoFetchModels' | 'autoSyncModels' | 'autoHideFailedModels') => {
    const newVal = !settings[key];
    setSettings((prev) => ({ ...prev, [key]: newVal }));
    try {
      await api.updateProviderSettings(presetId, { [key]: newVal });
    } catch (err: any) {
      alert(`Failed to update setting: ${err.message}`);
      setSettings((prev) => ({ ...prev, [key]: !newVal }));
    }
  };

  // Model Import Diff Handler
  const handleOpenImportDiff = async () => {
    try {
      setIsImporting(true);
      const res = await api.importProviderModels(presetId, false);
      setImportDiff({
        discoveredTotal: res.discoveredTotal,
        newModels: res.newModels,
        existingModels: res.existingModels,
        missingFromRemote: res.missingFromRemote,
      });
    } catch (err: any) {
      alert(`Failed to check remote models: ${err.message}`);
    } finally {
      setIsImporting(false);
    }
  };

  const handleApplyImportDiff = async () => {
    try {
      setIsImporting(true);
      await api.importProviderModels(presetId, true);
      setImportDiff(null);
      void fetchData();
    } catch (err: any) {
      alert(`Failed to import models: ${err.message}`);
    } finally {
      setIsImporting(false);
    }
  };

  // Toggle Model Visibility
  const handleToggleModelVisibility = async (model: GatewayModel) => {
    const nextVis = model.visible === false ? true : false;
    try {
      const updated = await api.updateModel(model.id, { visible: nextVis });
      setModels((prev) => prev.map((m) => (m.id === model.id ? updated : m)));
    } catch (err: any) {
      alert(`Failed to update model visibility: ${err.message}`);
    }
  };

  // Retest Single Model
  const handleTestModel = async (model: GatewayModel) => {
    setTestingModelIds((prev) => ({ ...prev, [model.id]: true }));
    try {
      const res = await api.testModel(model.provider, model.modelId);
      setModels((prev) =>
        prev.map((m) =>
          m.id === model.id
            ? {
                ...m,
                lastTestStatus: res.status,
                lastTestAt: res.testedAt,
                lastTestLatencyMs: res.latencyMs ?? null,
                lastTestError: res.error ?? null,
              }
            : m,
        ),
      );
    } catch (err: any) {
      setModels((prev) =>
        prev.map((m) =>
          m.id === model.id
            ? {
                ...m,
                lastTestStatus: 'failed',
                lastTestAt: new Date().toISOString(),
                lastTestError: err.message || 'Model test failed',
              }
            : m,
        ),
      );
    } finally {
      setTestingModelIds((prev) => ({ ...prev, [model.id]: false }));
    }
  };

  // Test All Models
  const handleTestAllModels = async () => {
    if (!confirm('Test all models for this provider? Billable models will execute a minimal 1-token call.')) return;
    setTestingAllModels(true);
    try {
      const res = await api.testAllProviderModels(presetId, settings.autoHideFailedModels);
      alert(`Completed testing ${res.testedCount} models.`);
      void fetchData();
    } catch (err: any) {
      alert(`Test all models failed: ${err.message}`);
    } finally {
      setTestingAllModels(false);
    }
  };

  // Add Custom Model
  const handleAddCustomModel = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomError(null);
    if (!customModelId.trim()) {
      setCustomError('Model ID is required.');
      return;
    }

    try {
      setIsAddingCustom(true);
      await api.createCustomModel({
        provider: presetId,
        modelId: customModelId.trim(),
        displayName: customDisplayName.trim() || undefined,
        apiFormat: 'chat_completions',
        endpoints: customEndpoints,
        vision: customVision,
      });

      setCustomModelId('');
      setCustomDisplayName('');
      setCustomVision(false);
      void fetchData();
    } catch (err: any) {
      setCustomError(err.message || 'Failed to add custom model.');
    } finally {
      setIsAddingCustom(false);
    }
  };

  // Playground Send Message
  const handleSendPlayground = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userInput.trim() || !playgroundModel || playgroundRunning) return;

    if (!costWarningAcknowledged) {
      setCostWarningAcknowledged(true);
    }

    const newMsgs = [
      ...messages,
      { role: 'user', content: userInput.trim() },
    ];
    setMessages(newMsgs);
    setUserInput('');
    setPlaygroundRunning(true);

    try {
      const payloadMessages = [
        ...(systemPrompt.trim() ? [{ role: 'system', content: systemPrompt.trim() }] : []),
        ...newMsgs,
      ];

      const res = await api.runPlayground({
        provider: presetId,
        modelId: playgroundModel,
        messages: payloadMessages,
      });

      const replyContent = res.choices?.[0]?.message?.content || res.text || '(Empty response)';
      setMessages([...newMsgs, { role: 'assistant', content: replyContent }]);

      setLastPlaygroundMeta({
        latencyMs: res.usageMeta?.latencyMs,
        tokensIn: res.usage?.prompt_tokens,
        tokensOut: res.usage?.completion_tokens,
        provider: res.provider || presetId,
        model: res.model || playgroundModel,
      });
    } catch (err: any) {
      setMessages([
        ...newMsgs,
        { role: 'assistant', content: `[Error: ${err.message || 'Playground request failed'}]` },
      ]);
    } finally {
      setPlaygroundRunning(false);
    }
  };

  // Filtered Accounts
  const filteredAccounts = useMemo(() => {
    return accounts.filter((acc) => {
      if (accountSearch) {
        const q = accountSearch.toLowerCase();
        const matchesLabel = acc.label.toLowerCase().includes(q);
        const matchesMasked = acc.maskedIdentity?.toLowerCase().includes(q);
        if (!matchesLabel && !matchesMasked) return false;
      }
      if (accountStatusFilter === 'active' && (!acc.enabled || acc.status === 'disabled' || acc.status === 'auth_failed')) return false;
      if (accountStatusFilter === 'error' && acc.status !== 'error' && acc.status !== 'auth_failed') return false;
      if (accountStatusFilter === 'quota' && acc.status !== 'quota_exhausted') return false;
      if (accountStatusFilter === 'disabled' && acc.enabled) return false;
      return true;
    });
  }, [accounts, accountSearch, accountStatusFilter]);

  // Model Price Counts (All, Free, Paid)
  const modelPriceCounts = useMemo(() => {
    let free = 0;
    let paid = 0;
    for (const m of models) {
      if (isModelFree(m)) free++;
      else paid++;
    }
    return { all: models.length, free, paid };
  }, [models]);

  // Filtered Models
  const filteredModels = useMemo(() => {
    let result = models.filter((m) => {
      if (modelFilterText) {
        const q = modelFilterText.toLowerCase();
        if (!m.modelId.toLowerCase().includes(q) && !m.displayName.toLowerCase().includes(q)) {
          return false;
        }
      }
      if (modelVisibilityFilter === 'visible' && m.visible === false) return false;
      if (modelVisibilityFilter === 'hidden' && m.visible !== false) return false;

      const isFree = isModelFree(m);
      if (modelPriceFilter === 'free' && !isFree) return false;
      if (modelPriceFilter === 'paid' && isFree) return false;

      return true;
    });

    if (freeFirst) {
      result = [...result].sort((a, b) => {
        const aFree = isModelFree(a) ? 1 : 0;
        const bFree = isModelFree(b) ? 1 : 0;
        return bFree - aFree;
      });
    }

    return result;
  }, [models, modelFilterText, modelVisibilityFilter, modelPriceFilter, freeFirst]);

  const activeModelCount = useMemo(() => {
    return models.filter((m) => m.enabled && m.visible !== false).length;
  }, [models]);

  if (loading) {
    return <LoadingSpinner text={`Loading details for ${presetId}...`} />;
  }

  if (error || !preset) {
    return (
      <ErrorView
        message={error || 'Provider not found'}
        onRetry={() => void fetchData()}
      />
    );
  }

  return (
    <div className="provider-detail-page" style={{ paddingBottom: '60px' }}>
      {/* 1. Header with Breadcrumbs & Actions */}
      <div className="detail-header" style={{ marginBottom: '24px' }}>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onBack}
          style={{ marginBottom: '12px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
        >
          ← Back to Providers
        </button>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <div
              className="provider-monogram"
              style={{
                width: '44px',
                height: '44px',
                borderRadius: '8px',
                background: 'var(--primary-color, #3b82f6)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700,
                fontSize: '18px',
              }}
            >
              {preset.displayName.slice(0, 2).toUpperCase()}
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <h1 style={{ margin: 0, fontSize: '24px', fontWeight: 700 }}>{preset.displayName}</h1>
                <span className="badge" style={{ fontSize: '12px' }}>
                  {accounts.length} connection{accounts.length === 1 ? '' : 's'}
                </span>
                {preset.tags?.includes('free_tier') && (
                  <span className="badge badge-success" title="Reported free tier (Rule R-54)">
                    Free Tier
                  </span>
                )}
              </div>
              <p style={{ margin: '4px 0 0 0', color: 'var(--text-muted)', fontSize: '13px' }}>
                {preset.description || `Configured ${preset.category} endpoints and routing`}
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {preset.docsUrl && (
              <a
                href={preset.docsUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-secondary"
                style={{ fontSize: '13px' }}
              >
                Docs ↗
              </a>
            )}
            {preset.notices && preset.notices.length > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ fontSize: '13px' }}
                onClick={() => setShowNoticesModal(true)}
              >
                ⓘ Policy & Notices ({preset.notices.length})
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 2. Connections Panel */}
      <section className="card" style={{ marginBottom: '28px', padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>Connections</h2>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              Priority drives router fallback order. Top row (#1) is routed first.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            {preset?.readiness === 'terms_blocked' ? (
              <button
                type="button"
                className="btn btn-secondary"
                disabled
                title="This provider is terms_blocked and cannot be connected or enabled (Rule R-68)"
                style={{ opacity: 0.6, cursor: 'not-allowed' }}
              >
                Blocked by Terms (Rule R-68)
              </button>
            ) : preset?.category === 'oauth' || preset?.authType?.startsWith('oauth2_') ? (
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setReconnectOAuthAccountId(undefined);
                    setShowOAuthModal(true);
                  }}
                >
                  + Connect with OAuth
                </button>
                {preset?.manifest?.connectionMethods?.includes('api_key') && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setShowAddAccountModal(true)}
                  >
                    + Add API Key
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setShowAddAccountModal(true)}
              >
                + Add Connection
              </button>
            )}
          </div>
        </div>

        {/* Search, Filters, Bulk Toolbar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="text"
              placeholder="🔍 Search accounts..."
              className="form-control"
              style={{ width: '200px', fontSize: '13px' }}
              value={accountSearch}
              onChange={(e) => setAccountSearch(e.target.value)}
            />
            <div className="button-group" style={{ display: 'inline-flex', gap: '4px' }}>
              {(['all', 'active', 'error', 'quota', 'disabled'] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  className={`btn btn-xs ${accountStatusFilter === filter ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ textTransform: 'capitalize' }}
                  onClick={() => setAccountStatusFilter(filter)}
                >
                  {filter}
                </button>
              ))}
            </div>
          </div>

          {selectedAccountIds.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                {selectedAccountIds.length} selected
              </span>
              <button
                type="button"
                className="btn btn-xs btn-secondary"
                onClick={() => void handleBulkAction('enable')}
              >
                Enable
              </button>
              <button
                type="button"
                className="btn btn-xs btn-secondary"
                onClick={() => void handleBulkAction('disable')}
              >
                Disable
              </button>
              <button
                type="button"
                className="btn btn-xs btn-secondary"
                onClick={() => void handleBulkAction('retest')}
              >
                Retest
              </button>
              <button
                type="button"
                className="btn btn-xs btn-danger"
                onClick={() => void handleBulkAction('delete')}
              >
                Delete
              </button>
            </div>
          )}
        </div>

        {filteredAccounts.length === 0 ? (
          <EmptyState
            title="No Connections Found"
            message={accounts.length === 0 ? "You haven't configured any credentials for this provider yet." : "No accounts match current filters."}
            actionLabel={accounts.length === 0 ? "+ Add First Connection" : undefined}
            onAction={accounts.length === 0 ? () => setShowAddAccountModal(true) : undefined}
          />
        ) : (
          <div className="table-responsive">
            <table className="table" style={{ width: '100%', fontSize: '13px', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left', color: 'var(--text-muted)' }}>
                  <th style={{ width: '32px', padding: '8px' }}>
                    <input
                      type="checkbox"
                      checked={selectedAccountIds.length === filteredAccounts.length && filteredAccounts.length > 0}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedAccountIds(filteredAccounts.map((a) => a.id));
                        else setSelectedAccountIds([]);
                      }}
                    />
                  </th>
                  <th style={{ width: '70px', padding: '8px' }}>Order</th>
                  <th style={{ padding: '8px' }}>Label / Identity</th>
                  <th style={{ padding: '8px' }}>Status</th>
                  <th style={{ padding: '8px' }}>Last Tested</th>
                  <th style={{ width: '180px', padding: '8px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredAccounts.map((account, idx) => {
                  const isTesting = Boolean(testingAccountIds[account.id]);
                  const isSelected = selectedAccountIds.includes(account.id);

                  return (
                    <tr
                      key={account.id}
                      style={{
                        borderBottom: '1px solid var(--border-color)',
                        background: isSelected ? 'var(--surface-hover)' : 'transparent',
                        opacity: account.enabled ? 1 : 0.6,
                      }}
                    >
                      <td style={{ padding: '8px' }}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedAccountIds([...selectedAccountIds, account.id]);
                            else setSelectedAccountIds(selectedAccountIds.filter((id) => id !== account.id));
                          }}
                        />
                      </td>
                      <td style={{ padding: '8px', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <span style={{ fontWeight: 600, color: 'var(--text-muted)' }}>#{idx + 1}</span>
                          <button
                            type="button"
                            className="btn-icon"
                            disabled={idx === 0}
                            title="Increase priority (route first)"
                            onClick={() => void handleMovePriority(idx, 'up')}
                            style={{ padding: '2px 4px', fontSize: '10px' }}
                          >
                            ▲
                          </button>
                          <button
                            type="button"
                            className="btn-icon"
                            disabled={idx === accounts.length - 1}
                            title="Decrease priority"
                            onClick={() => void handleMovePriority(idx, 'down')}
                            style={{ padding: '2px 4px', fontSize: '10px' }}
                          >
                            ▼
                          </button>
                        </div>
                      </td>
                      <td style={{ padding: '8px' }}>
                        <div style={{ fontWeight: 600 }}>{account.label}</div>
                        <div style={{ fontSize: '12px', fontFamily: 'monospace', color: 'var(--text-muted)' }}>
                          {account.maskedIdentity || '(No masked identity recorded)'}
                        </div>
                      </td>
                      <td style={{ padding: '8px' }}>
                        <span
                          className={`status-pill ${
                            !account.enabled
                              ? 'status-disabled'
                              : account.status === 'healthy' || account.status === 'connected'
                              ? 'status-ok'
                              : account.status === 'needs_reauth'
                              ? 'status-error'
                              : account.status === 'error' || account.status === 'auth_failed'
                              ? 'status-error'
                              : 'status-warning'
                          }`}
                        >
                          {!account.enabled
                            ? 'Disabled'
                            : account.status === 'needs_reauth'
                            ? 'Needs Reauth'
                            : account.status}
                        </span>
                        {Boolean(account.oauthMeta?.['expires_at']) && (
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
                            Expires: {new Date(account.oauthMeta!['expires_at'] as number).toLocaleDateString()}
                          </div>
                        )}
                        {account.lastErrorCategory && (
                          <div style={{ fontSize: '11px', color: 'var(--error-color, #ef4444)', marginTop: '2px' }}>
                            {account.lastErrorCategory}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '8px', color: 'var(--text-muted)', fontSize: '12px' }}>
                        {account.lastTestAt ? new Date(account.lastTestAt).toLocaleTimeString() : 'Never'}
                      </td>
                      <td style={{ padding: '8px', textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                          {account.authType?.startsWith('oauth2_') && (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary"
                              onClick={() => {
                                setReconnectOAuthAccountId(account.id);
                                setShowOAuthModal(true);
                              }}
                              title="Reconnect OAuth connection"
                            >
                              Reconnect
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-xs btn-secondary"
                            disabled={isTesting}
                            onClick={() => void handleTestAccount(account.id)}
                            title="Retest connection"
                          >
                            {isTesting ? 'Testing...' : 'Retest'}
                          </button>
                          <button
                            type="button"
                            className={`btn btn-xs ${account.enabled ? 'btn-secondary' : 'btn-primary'}`}
                            onClick={() => void handleToggleAccount(account)}
                            title={account.enabled ? 'Disable connection' : 'Enable connection'}
                          >
                            {account.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs btn-secondary"
                            onClick={() => setEditingAccount(account)}
                            title="Edit label or replace secret"
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs btn-danger"
                            onClick={() => void handleDeleteAccount(account.id)}
                            title="Delete connection"
                          >
                            🗑
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. Available Models Panel */}
      <section className="card" style={{ marginBottom: '28px', padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>Available Models</h2>
              <span className="badge">
                {activeModelCount} / {models.length} active
              </span>
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              Hidden models are excluded from /v1/models and combo routers.
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {preset.discovery?.modelsEndpoint && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={isImporting}
                onClick={() => void handleOpenImportDiff()}
              >
                {isImporting ? 'Checking...' : 'Import from /models'}
              </button>
            )}

            <button
              type="button"
              className="btn btn-secondary"
              disabled={testingAllModels || models.length === 0}
              onClick={() => void handleTestAllModels()}
            >
              {testingAllModels ? 'Testing Models...' : 'Test All Models'}
            </button>
          </div>
        </div>

        {/* Sync Settings Toggles */}
        <div style={{ display: 'flex', gap: '16px', padding: '10px 14px', background: 'var(--surface-sunken)', borderRadius: '6px', marginBottom: '16px', flexWrap: 'wrap', fontSize: '13px' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={settings.autoFetchModels}
              onChange={() => void handleToggleSetting('autoFetchModels')}
            />
            Auto-fetch models
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={settings.autoSyncModels}
              onChange={() => void handleToggleSetting('autoSyncModels')}
            />
            Auto-sync (additive only)
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={settings.autoHideFailedModels}
              onChange={() => void handleToggleSetting('autoHideFailedModels')}
            />
            Auto-hide failed models
          </label>
        </div>

        {/* Models Filter Toolbar */}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap' }}>
          <input
            type="text"
            placeholder="🔍 Filter models..."
            className="form-control"
            style={{ width: '200px', fontSize: '13px' }}
            value={modelFilterText}
            onChange={(e) => setModelFilterText(e.target.value)}
          />

          <div className="button-group" style={{ display: 'inline-flex', gap: '4px' }}>
            {(['all', 'visible', 'hidden'] as const).map((v) => (
              <button
                key={v}
                type="button"
                className={`btn btn-xs ${modelVisibilityFilter === v ? 'btn-primary' : 'btn-secondary'}`}
                style={{ textTransform: 'capitalize' }}
                onClick={() => setModelVisibilityFilter(v)}
              >
                {v}
              </button>
            ))}
          </div>

          <div className="button-group" style={{ display: 'inline-flex', gap: '4px' }}>
            {(['all', 'free', 'paid'] as const).map((p) => {
              const count =
                p === 'all'
                  ? modelPriceCounts.all
                  : p === 'free'
                  ? modelPriceCounts.free
                  : modelPriceCounts.paid;
              return (
                <button
                  key={p}
                  type="button"
                  className={`btn btn-xs ${modelPriceFilter === p ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ textTransform: 'capitalize' }}
                  onClick={() => setModelPriceFilter(p)}
                >
                  {p} ({count})
                </button>
              );
            })}
          </div>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', cursor: 'pointer', marginLeft: 'auto' }}>
            <input
              type="checkbox"
              checked={freeFirst}
              onChange={(e) => setFreeFirst(e.target.checked)}
            />
            Free first
          </label>
        </div>

        {/* Models Grid */}
        {filteredModels.length === 0 ? (
          <EmptyState
            title="No Models Match"
            message="Try clearing your search or import models from the provider."
          />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '12px' }}>
            {filteredModels.map((model) => {
              const isFree = isModelFree(model);
              const hasPrice = model.priceInputPerMtok != null || model.priceOutputPerMtok != null;
              const isHidden = model.visible === false;
              const isTesting = Boolean(testingModelIds[model.id]);
              const testPassed = model.lastTestStatus === 'passed' || model.lastTestStatus === 'healthy';
              const testFailed = model.lastTestStatus === 'failed' || model.lastTestStatus === 'error';

              return (
                <div
                  key={model.id}
                  style={{
                    border: testFailed
                      ? '1px solid rgba(239, 68, 68, 0.45)'
                      : testPassed
                      ? '1px solid rgba(16, 185, 129, 0.4)'
                      : '1px solid var(--border-color)',
                    borderRadius: '8px',
                    padding: '12px',
                    background: isHidden ? 'var(--surface-sunken)' : 'var(--surface-card)',
                    opacity: isHidden ? 0.65 : 1,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    boxShadow: testPassed
                      ? '0 0 10px rgba(16, 185, 129, 0.08)'
                      : testFailed
                      ? '0 0 10px rgba(239, 68, 68, 0.08)'
                      : undefined,
                    transition: 'all 0.2s ease',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '6px', gap: '8px' }}>
                      <div style={{ fontWeight: 600, fontSize: '14px', wordBreak: 'break-all' }}>
                        {model.modelId}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                        {/* Test Status Indicator Badge */}
                        {isTesting ? (
                          <span
                            className="badge"
                            style={{
                              fontSize: '10px',
                              background: 'rgba(245, 158, 11, 0.15)',
                              color: '#f59e0b',
                              border: '1px solid rgba(245, 158, 11, 0.4)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                            }}
                          >
                            <span
                              style={{
                                width: '6px',
                                height: '6px',
                                borderRadius: '50%',
                                background: '#f59e0b',
                              }}
                            />
                            Testing...
                          </span>
                        ) : testPassed ? (
                          <span
                            className="badge badge-success"
                            style={{
                              fontSize: '10px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                            }}
                            title={`Working! Tested ${model.lastTestAt ? new Date(model.lastTestAt).toLocaleTimeString() : 'recently'}${model.lastTestLatencyMs ? ` (${model.lastTestLatencyMs}ms)` : ''}`}
                          >
                            <span
                              style={{
                                width: '6px',
                                height: '6px',
                                borderRadius: '50%',
                                background: '#10b981',
                                display: 'inline-block',
                                boxShadow: '0 0 6px #10b981',
                              }}
                            />
                            Working
                          </span>
                        ) : testFailed ? (
                          <span
                            className="badge"
                            style={{
                              fontSize: '10px',
                              background: 'rgba(239, 68, 68, 0.15)',
                              color: '#ef4444',
                              border: '1px solid rgba(239, 68, 68, 0.35)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              cursor: 'help',
                            }}
                            title={model.lastTestError || 'Test failed'}
                          >
                            <span
                              style={{
                                width: '6px',
                                height: '6px',
                                borderRadius: '50%',
                                background: '#ef4444',
                                display: 'inline-block',
                                boxShadow: '0 0 6px #ef4444',
                              }}
                            />
                            Error
                          </span>
                        ) : null}

                        <span className="badge" style={{ fontSize: '10px', textTransform: 'uppercase' }}>
                          {model.source}
                        </span>
                      </div>
                    </div>

                    <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '8px' }}>
                      {model.displayName !== model.modelId ? model.displayName : ''}
                    </div>

                    <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginBottom: '8px' }}>
                      {isFree ? (
                        <span
                          className="badge badge-success"
                          style={{
                            fontSize: '11px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '3px',
                            fontWeight: 600,
                          }}
                        >
                          ✓ Free
                        </span>
                      ) : hasPrice ? (
                        <span className="badge" style={{ fontSize: '11px' }}>
                          ${model.priceInputPerMtok ?? 0} / Mtok
                        </span>
                      ) : (
                        <span className="badge" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                          Unknown price
                        </span>
                      )}

                      {model.capabilities.vision && (
                        <span className="badge badge-info" style={{ fontSize: '11px' }}>
                          Vision
                        </span>
                      )}
                      {model.capabilities.tools && (
                        <span className="badge" style={{ fontSize: '11px' }}>
                          Tools
                        </span>
                      )}
                    </div>

                    {/* If test failed with an error message, display an error alert note */}
                    {testFailed && model.lastTestError && (
                      <div
                        style={{
                          fontSize: '11px',
                          color: '#f87171',
                          background: 'rgba(239, 68, 68, 0.1)',
                          border: '1px solid rgba(239, 68, 68, 0.25)',
                          borderRadius: '4px',
                          padding: '4px 8px',
                          marginBottom: '8px',
                          wordBreak: 'break-word',
                        }}
                      >
                        ⚠️ {model.lastTestError}
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid var(--border-color)', paddingTop: '8px', marginTop: '8px' }}>
                    <div style={{ display: 'flex', gap: '4px' }}>
                      <button
                        type="button"
                        className="btn-icon"
                        title={isHidden ? 'Make visible' : 'Hide model'}
                        onClick={() => void handleToggleModelVisibility(model)}
                        style={{ fontSize: '14px' }}
                      >
                        {isHidden ? '👁‍🗨' : '👁'}
                      </button>
                      <button
                        type="button"
                        className="btn-icon"
                        title="Compatibility overrides"
                        onClick={() => setCompatibilityModel(model)}
                        style={{ fontSize: '13px' }}
                      >
                        ⚙
                      </button>
                      <button
                        type="button"
                        className="btn-icon"
                        title="Copy Model ID"
                        onClick={() => {
                          void navigator.clipboard.writeText(model.id);
                          alert(`Copied "${model.id}"`);
                        }}
                        style={{ fontSize: '13px' }}
                      >
                        ⧉
                      </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {testPassed && model.lastTestLatencyMs != null && (
                        <span style={{ fontSize: '11px', color: '#10b981', fontWeight: 500 }}>
                          {model.lastTestLatencyMs}ms
                        </span>
                      )}
                      <button
                        type="button"
                        className="btn btn-xs btn-secondary"
                        disabled={isTesting}
                        onClick={() => void handleTestModel(model)}
                        title={testFailed && model.lastTestError ? model.lastTestError : 'Test model'}
                      >
                        {isTesting ? 'Testing...' : '▶ Test'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. Custom Models Panel */}
      <section className="card" style={{ marginBottom: '28px', padding: '20px' }}>
        <h2 style={{ margin: '0 0 12px 0', fontSize: '18px', fontWeight: 600 }}>Custom Models (§5.4)</h2>
        <div style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '16px' }}>
          Define unlisted or custom fine-tuned model IDs for this provider.
        </div>

        <form onSubmit={handleAddCustomModel} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', alignItems: 'end' }}>
          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
              Model ID *
            </label>
            <input
              type="text"
              className="form-control"
              placeholder="e.g. ft:gpt-4o:my-org:custom-01"
              value={customModelId}
              onChange={(e) => setCustomModelId(e.target.value)}
              required
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
              Display Name (Optional)
            </label>
            <input
              type="text"
              className="form-control"
              placeholder="e.g. My Fine-Tuned 4o"
              value={customDisplayName}
              onChange={(e) => setCustomDisplayName(e.target.value)}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
              Supported Endpoints
            </label>
            <div style={{ display: 'flex', gap: '10px', marginTop: '6px', fontSize: '13px' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <input
                  type="checkbox"
                  checked={customEndpoints.includes('chat')}
                  onChange={(e) => {
                    if (e.target.checked) setCustomEndpoints([...customEndpoints, 'chat']);
                    else setCustomEndpoints(customEndpoints.filter((x) => x !== 'chat'));
                  }}
                />
                Chat
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <input
                  type="checkbox"
                  checked={customEndpoints.includes('embeddings')}
                  onChange={(e) => {
                    if (e.target.checked) setCustomEndpoints([...customEndpoints, 'embeddings']);
                    else setCustomEndpoints(customEndpoints.filter((x) => x !== 'embeddings'));
                  }}
                />
                Embeddings
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <input
                  type="checkbox"
                  checked={customVision}
                  onChange={(e) => setCustomVision(e.target.checked)}
                />
                Vision
              </label>
            </div>
          </div>

          <div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={isAddingCustom}
              style={{ width: '100%' }}
            >
              {isAddingCustom ? 'Adding...' : '+ Add Custom Model'}
            </button>
          </div>
        </form>

        {customError && (
          <div style={{ color: 'var(--error-color, #ef4444)', marginTop: '8px', fontSize: '13px' }}>
            {customError}
          </div>
        )}
      </section>

      {/* 5. Server-side Playground Panel */}
      <section className="card" style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>Playground (§5.5)</h2>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              Server-side execution through the real routing pipeline. Zero API keys delivered to browser (Rule R-50).
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <label style={{ fontSize: '13px', fontWeight: 500 }}>Model:</label>
            <select
              className="form-control"
              style={{ minWidth: '180px', fontSize: '13px' }}
              value={playgroundModel}
              onChange={(e) => setPlaygroundModel(e.target.value)}
            >
              {models.map((m) => (
                <option key={m.modelId} value={m.modelId}>
                  {m.displayName || m.modelId} {m.visible === false ? '(Hidden)' : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Cost warning banner */}
        <div style={{ background: 'var(--surface-sunken)', padding: '10px 14px', borderRadius: '6px', marginBottom: '14px', fontSize: '12px', color: 'var(--text-muted)' }}>
          ℹ️ Playground requests invoke your active provider account. Non-free models will accrue standard API usage costs.
        </div>

        {/* Chat log */}
        <div
          style={{
            minHeight: '220px',
            maxHeight: '400px',
            overflowY: 'auto',
            border: '1px solid var(--border-color)',
            borderRadius: '6px',
            padding: '12px',
            background: 'var(--bg-inset)',
            marginBottom: '12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          {messages.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', textAlign: 'center', margin: 'auto', fontSize: '13px' }}>
              Send a message below to test model routing and response quality.
            </div>
          ) : (
            messages.map((msg, i) => (
              <div
                key={i}
                style={{
                  alignSelf: msg.role === 'user' ? 'flex-end' : 'flex-start',
                  maxWidth: '80%',
                  background: msg.role === 'user' ? 'var(--primary-color, #3b82f6)' : 'var(--surface-card)',
                  color: msg.role === 'user' ? '#fff' : 'var(--text-primary)',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  fontSize: '13px',
                  whiteSpace: 'pre-wrap',
                  border: msg.role === 'assistant' ? '1px solid var(--border-color)' : 'none',
                }}
              >
                <div style={{ fontSize: '10px', opacity: 0.8, marginBottom: '2px', textTransform: 'capitalize' }}>
                  {msg.role}
                </div>
                {msg.content}
              </div>
            ))
          )}
          {playgroundRunning && (
            <div style={{ alignSelf: 'flex-start', color: 'var(--text-muted)', fontSize: '12px' }}>
              Waiting for provider completion...
            </div>
          )}
        </div>

        {/* Telemetry info */}
        {lastPlaygroundMeta && (
          <div style={{ display: 'flex', gap: '12px', marginBottom: '12px', fontSize: '12px', color: 'var(--text-muted)' }}>
            {lastPlaygroundMeta.latencyMs != null && (
              <span>Latency: <strong>{lastPlaygroundMeta.latencyMs} ms</strong></span>
            )}
            {lastPlaygroundMeta.tokensIn != null && (
              <span>Prompt tokens: <strong>{lastPlaygroundMeta.tokensIn}</strong></span>
            )}
            {lastPlaygroundMeta.tokensOut != null && (
              <span>Completion tokens: <strong>{lastPlaygroundMeta.tokensOut}</strong></span>
            )}
            <span>Routed provider: <strong>{lastPlaygroundMeta.provider}</strong></span>
          </div>
        )}

        {/* System prompt toggle / edit */}
        <div style={{ marginBottom: '10px' }}>
          <details style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
            <summary style={{ cursor: 'pointer' }}>System Prompt Configuration</summary>
            <input
              type="text"
              className="form-control"
              style={{ marginTop: '6px', fontSize: '13px' }}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="System prompt..."
            />
          </details>
        </div>

        {/* Input form */}
        <form onSubmit={handleSendPlayground} style={{ display: 'flex', gap: '8px' }}>
          <input
            type="text"
            className="form-control"
            placeholder="Type message to playground..."
            value={userInput}
            onChange={(e) => setUserInput(e.target.value)}
            disabled={playgroundRunning}
            style={{ fontSize: '13px' }}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={playgroundRunning || !userInput.trim()}
          >
            {playgroundRunning ? 'Sending...' : 'Send'}
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setMessages([]);
                setLastPlaygroundMeta(null);
              }}
            >
              Clear
            </button>
          )}
        </form>
      </section>

      {/* MODALS */}

      {/* 1. Notices Modal */}
      {showNoticesModal && (
        <NoticesModal
          isOpen={showNoticesModal}
          providerName={preset.displayName}
          notices={preset.notices}
          onClose={() => setShowNoticesModal(false)}
        />
      )}

      {/* 2. Add Connection Modal */}
      {showAddAccountModal && (
        <AddAccountModal
          preset={preset}
          onClose={() => setShowAddAccountModal(false)}
          onSuccess={() => {
            setShowAddAccountModal(false);
            void fetchData();
          }}
        />
      )}

      {/* 2b. OAuth Connect Modal (§6.6, Phase 18) */}
      {showOAuthModal && (
        <OAuthConnectModal
          isOpen={showOAuthModal}
          onClose={() => setShowOAuthModal(false)}
          presetId={preset.id}
          presetName={preset.displayName}
          authType={preset.authType as 'oauth2_pkce' | 'oauth2_device'}
          reconnectAccountId={reconnectOAuthAccountId}
          onSuccess={() => {
            setShowOAuthModal(false);
            void fetchData();
          }}
        />
      )}

      {/* 3. Edit Account Modal (Write-Only Secrets R-45) */}
      {editingAccount && (
        <EditAccountModal
          account={editingAccount}
          onClose={() => setEditingAccount(null)}
          onSuccess={() => {
            setEditingAccount(null);
            void fetchData();
          }}
        />
      )}

      {/* 4. Compatibility Dialog */}
      {compatibilityModel && (
        <CompatibilityDialog
          model={compatibilityModel}
          onClose={() => setCompatibilityModel(null)}
          onSuccess={(updated) => {
            setModels((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
            setCompatibilityModel(null);
          }}
        />
      )}

      {/* 5. Import Models Diff Modal */}
      {importDiff && (
        <ImportDiffModal
          diff={importDiff}
          onClose={() => setImportDiff(null)}
          onApply={() => void handleApplyImportDiff()}
          isApplying={isImporting}
        />
      )}
    </div>
  );
}

// Subcomponents: Modals

function AddAccountModal({
  preset,
  onClose,
  onSuccess,
}: {
  preset: ProviderPreset;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [label, setLabel] = useState(`${preset.displayName} Connection`);
  const [formData, setFormData] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const apiKey = formData['apiKey'] || Object.values(formData)[0] || '';
      await api.createProvider({
        provider: preset.id,
        label: label.trim(),
        apiKey,
        authType: preset.authType,
        enabled: true,
      });

      onSuccess();
    } catch (err: any) {
      setError(err.message || 'Failed to create connection');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal title={`Add ${preset.displayName} Connection`} onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <div style={{ marginBottom: '12px' }}>
          <label style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '4px' }}>
            Connection Label *
          </label>
          <input
            type="text"
            className="form-control"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            required
          />
        </div>

        {preset.credentialFields.map((field) => (
          <div key={field.key} style={{ marginBottom: '12px' }}>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '4px' }}>
              {field.label} {field.required ? '*' : ''}
            </label>
            <input
              type={field.type === 'password' ? 'password' : 'text'}
              className="form-control"
              placeholder={field.placeholder || `Enter ${field.label}`}
              value={formData[field.key] || ''}
              onChange={(e) => setFormData({ ...formData, [field.key]: e.target.value })}
              required={field.required}
            />
            {field.description && (
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
                {field.description}
              </div>
            )}
          </div>
        ))}

        <div style={{ background: 'var(--surface-sunken)', padding: '10px', borderRadius: '6px', fontSize: '12px', color: 'var(--text-muted)', marginBottom: '14px' }}>
          🔒 <strong>Write-Only Security (Rule R-45):</strong> Credentials are encrypted with AES-256-GCM. The plaintext secret is never returned to the browser or stored in logs.
        </div>

        {error && (
          <div style={{ color: 'var(--error-color, #ef4444)', fontSize: '13px', marginBottom: '12px' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? 'Saving...' : 'Save Connection'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function EditAccountModal({
  account,
  onClose,
  onSuccess,
}: {
  account: ProviderAccount;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [label, setLabel] = useState(account.label);
  const [newSecret, setNewSecret] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      await api.updateProvider(account.id, {
        label: label.trim(),
        apiKey: newSecret.trim() ? newSecret.trim() : undefined,
      });

      onSuccess();
    } catch (err: any) {
      setError(err.message || 'Failed to update connection');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal title={`Edit Connection: ${account.label}`} onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <div style={{ marginBottom: '12px' }}>
          <label style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '4px' }}>
            Connection Label
          </label>
          <input
            type="text"
            className="form-control"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            required
          />
        </div>

        <div style={{ marginBottom: '12px' }}>
          <label style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '4px' }}>
            Current Identity
          </label>
          <input
            type="text"
            className="form-control"
            value={account.maskedIdentity || '(No masked identity recorded)'}
            disabled
          />
        </div>

        <div style={{ marginBottom: '14px' }}>
          <label style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '4px' }}>
            Replace Credential (Leave blank to keep existing)
          </label>
          <input
            type="password"
            className="form-control"
            placeholder="Enter new secret key..."
            value={newSecret}
            onChange={(e) => setNewSecret(e.target.value)}
          />
        </div>

        <div style={{ background: 'var(--surface-sunken)', padding: '10px', borderRadius: '6px', fontSize: '12px', color: 'var(--text-muted)', marginBottom: '14px' }}>
          🔒 Existing secrets cannot be viewed or downloaded (Rule R-45).
        </div>

        {error && (
          <div style={{ color: 'var(--error-color, #ef4444)', fontSize: '13px', marginBottom: '12px' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function CompatibilityDialog({
  model,
  onClose,
  onSuccess,
}: {
  model: GatewayModel;
  onClose: () => void;
  onSuccess: (updated: GatewayModel) => void;
}) {
  const [chat, setChat] = useState<boolean>(model.capabilities.chat ?? true);
  const [stream, setStream] = useState<boolean>(model.capabilities.stream ?? true);
  const [tools, setTools] = useState<boolean>(model.capabilities.tools ?? true);
  const [vision, setVision] = useState<boolean>(model.capabilities.vision ?? false);
  const [contextLimit, setContextLimit] = useState<number | ''>(model.contextLimit ?? '');
  const [maxOutputTokens, setMaxOutputTokens] = useState<number | ''>(model.maxOutputTokens ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const updated = await api.updateModel(model.id, {
        capabilities: { chat, stream, tools, vision },
        contextLimit: contextLimit === '' ? null : Number(contextLimit),
        maxOutputTokens: maxOutputTokens === '' ? null : Number(maxOutputTokens),
      });

      onSuccess(updated);
    } catch (err: any) {
      setError(err.message || 'Failed to update compatibility');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal title={`Compatibility Overrides: ${model.modelId}`} onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <div style={{ marginBottom: '14px' }}>
          <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '8px' }}>
            Capability Flags (§5.3)
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}>
              <input type="checkbox" checked={chat} onChange={(e) => setChat(e.target.checked)} />
              Chat Completions
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}>
              <input type="checkbox" checked={stream} onChange={(e) => setStream(e.target.checked)} />
              Streaming (SSE)
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}>
              <input type="checkbox" checked={tools} onChange={(e) => setTools(e.target.checked)} />
              Function / Tool Calling
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}>
              <input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} />
              Vision / Image Input
            </label>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '14px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
              Context Limit (Tokens)
            </label>
            <input
              type="number"
              className="form-control"
              placeholder="e.g. 128000"
              value={contextLimit}
              onChange={(e) => setContextLimit(e.target.value === '' ? '' : Number(e.target.value))}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 500, marginBottom: '4px' }}>
              Max Output Tokens
            </label>
            <input
              type="number"
              className="form-control"
              placeholder="e.g. 4096"
              value={maxOutputTokens}
              onChange={(e) => setMaxOutputTokens(e.target.value === '' ? '' : Number(e.target.value))}
            />
          </div>
        </div>

        {error && (
          <div style={{ color: 'var(--error-color, #ef4444)', fontSize: '13px', marginBottom: '12px' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? 'Saving...' : 'Save Overrides'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ImportDiffModal({
  diff,
  onClose,
  onApply,
  isApplying,
}: {
  diff: {
    discoveredTotal: number;
    newModels: string[];
    existingModels: string[];
    missingFromRemote: string[];
  };
  onClose: () => void;
  onApply: () => void;
  isApplying: boolean;
}) {
  return (
    <Modal title="Discovered Models Diff Preview" onClose={onClose}>
      <div style={{ marginBottom: '16px' }}>
        <p style={{ fontSize: '13px', color: 'var(--text-muted)', margin: '0 0 12px 0' }}>
          Fetched {diff.discoveredTotal} model(s) from provider catalog. Only <strong>additive</strong> updates will be applied.
        </p>

        <div style={{ display: 'flex', gap: '16px', marginBottom: '14px', fontSize: '13px' }}>
          <div>
            <span className="badge badge-success">+{diff.newModels.length} New</span>
          </div>
          <div>
            <span className="badge">{diff.existingModels.length} Existing</span>
          </div>
          {diff.missingFromRemote.length > 0 && (
            <div>
              <span className="badge badge-warning">{diff.missingFromRemote.length} Not in Remote</span>
            </div>
          )}
        </div>

        {diff.newModels.length > 0 && (
          <div style={{ maxHeight: '160px', overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: '6px', padding: '8px', marginBottom: '12px' }}>
            <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>New Models to Add:</div>
            <ul style={{ margin: 0, paddingLeft: '20px', fontSize: '12px' }}>
              {diff.newModels.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        )}

        {diff.missingFromRemote.length > 0 && (
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', background: 'var(--surface-sunken)', padding: '8px', borderRadius: '6px' }}>
            Note: {diff.missingFromRemote.length} existing models were not listed in the remote endpoint. In accordance with safety rules, existing models are never automatically deleted.
          </div>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={isApplying || diff.newModels.length === 0}
          onClick={onApply}
        >
          {isApplying ? 'Applying...' : `Apply ${diff.newModels.length} New Models`}
        </button>
      </div>
    </Modal>
  );
}
