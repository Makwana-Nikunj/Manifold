import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { ProviderAccount, ProviderPreset } from '../types.js';

export function ProvidersPage() {
  const [providers, setProviders] = useState<ProviderAccount[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modal state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState('');
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [priority, setPriority] = useState(0);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Test connection feedback
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<
    Record<string, { status: string; latencyMs: number; error?: string }>
  >({});

  // Refresh models feedback
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [refreshResult, setRefreshResult] = useState<Record<string, string>>({});

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [provList, presetList] = await Promise.all([api.getProviders(), api.getPresets()]);
      setProviders(provList);
      setPresets(presetList);
      if (presetList.length > 0 && !selectedPreset) {
        setSelectedPreset(presetList[0]?.id ?? '');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load provider accounts');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPreset || !label || !apiKey) {
      setFormError('Preset, label, and API key are required.');
      return;
    }

    setSaving(true);
    setFormError(null);

    try {
      await api.createProvider({
        provider: selectedPreset,
        label,
        apiKey,
        priority,
        enabled: true,
      });
      setIsAddModalOpen(false);
      setLabel('');
      setApiKey('');
      setPriority(0);
      await fetchData();
    } catch (err: any) {
      setFormError(err.message || 'Failed to add provider account');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (acc: ProviderAccount) => {
    try {
      await api.updateProvider(acc.id, { enabled: !acc.enabled });
      setProviders((prev) =>
        prev.map((p) => (p.id === acc.id ? { ...p, enabled: !p.enabled } : p)),
      );
    } catch (err: any) {
      alert(`Failed to update provider status: ${err.message}`);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to delete this provider account?')) return;
    try {
      await api.deleteProvider(id);
      setProviders((prev) => prev.filter((p) => p.id !== id));
    } catch (err: any) {
      alert(`Failed to delete provider: ${err.message}`);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const res = await api.testProvider(id);
      setTestResult((prev) => ({ ...prev, [id]: res }));
      setProviders((prev) =>
        prev.map((p) =>
          p.id === id ? { ...p, status: res.status, lastCheckedAt: new Date().toISOString() } : p,
        ),
      );
    } catch (err: any) {
      setTestResult((prev) => ({
        ...prev,
        [id]: { status: 'error', latencyMs: 0, error: err.message },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleRefreshModels = async (id: string) => {
    setRefreshingId(id);
    try {
      const res = await api.refreshProviderModels(id);
      setRefreshResult((prev) => ({
        ...prev,
        [id]: `Discovered ${res.discoveredCount} models successfully!`,
      }));
    } catch (err: any) {
      setRefreshResult((prev) => ({
        ...prev,
        [id]: `Failed: ${err.message}`,
      }));
    } finally {
      setRefreshingId(null);
    }
  };

  if (loading) return <LoadingSpinner text="Loading provider accounts..." />;
  if (error) return <ErrorState message={error} onRetry={fetchData} />;

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>Provider Accounts</h2>
          <p className="page-subtitle">
            Configure upstream LLM providers with encrypted credentials
          </p>
        </div>
        <button className="btn btn-primary" onClick={() => setIsAddModalOpen(true)}>
          + Add Account
        </button>
      </div>

      {providers.length === 0 ? (
        <EmptyState
          title="No provider accounts yet"
          message="Add your first AI provider (such as OpenAI, Groq, or OpenRouter) to enable routing."
          actionLabel="Add Provider Account"
          onAction={() => setIsAddModalOpen(true)}
        />
      ) : (
        <div className="table-card">
          <table className="data-table">
            <thead>
              <tr>
                <th>Provider</th>
                <th>Label</th>
                <th>Priority</th>
                <th>Status</th>
                <th>Enabled</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((acc) => {
                const test = testResult[acc.id];
                const refresh = refreshResult[acc.id];
                return (
                  <tr key={acc.id}>
                    <td>
                      <span className="badge badge-provider">{acc.provider}</span>
                    </td>
                    <td>
                      <strong>{acc.label}</strong>
                      <div className="meta-text">ID: {acc.id}</div>
                    </td>
                    <td>{acc.priority}</td>
                    <td>
                      <span className={`status-pill status-${acc.status}`}>{acc.status}</span>
                      {test && (
                        <div className="meta-text">
                          {test.status === 'healthy'
                            ? `✓ ${test.latencyMs}ms`
                            : `✗ ${test.error || test.status}`}
                        </div>
                      )}
                      {refresh && <div className="meta-text text-info">{refresh}</div>}
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        checked={acc.enabled}
                        onChange={() => handleToggleEnabled(acc)}
                      />
                    </td>
                    <td>
                      <div className="btn-group">
                        <button
                          className="btn btn-secondary btn-xs"
                          onClick={() => handleTest(acc.id)}
                          disabled={testingId === acc.id}
                        >
                          {testingId === acc.id ? 'Testing...' : 'Test'}
                        </button>
                        <button
                          className="btn btn-secondary btn-xs"
                          onClick={() => handleRefreshModels(acc.id)}
                          disabled={refreshingId === acc.id}
                        >
                          {refreshingId === acc.id ? 'Syncing...' : 'Sync Models'}
                        </button>
                        <button
                          className="btn btn-danger btn-xs"
                          onClick={() => handleDelete(acc.id)}
                        >
                          Delete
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

      {/* Add Provider Modal */}
      {isAddModalOpen && (
        <Modal title="Add Provider Account" onClose={() => setIsAddModalOpen(false)}>
          <form onSubmit={handleCreate} className="modal-form">
            <div className="form-group">
              <label>Provider Preset</label>
              <select
                className="form-control"
                value={selectedPreset}
                onChange={(e) => setSelectedPreset(e.target.value)}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName} ({p.baseUrl})
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label>Account Label</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. Production Primary, Personal Dev"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                required
              />
            </div>

            <div className="form-group">
              <label>API Key / Secret</label>
              <input
                type="password"
                className="form-control"
                placeholder="sk-..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                required
              />
              <span className="form-help">
                Encrypted with AES-256-GCM. Never logged or shown again.
              </span>
            </div>

            <div className="form-group">
              <label>Priority (Higher = Preferred)</label>
              <input
                type="number"
                className="form-control"
                value={priority}
                onChange={(e) => setPriority(parseInt(e.target.value, 10) || 0)}
              />
            </div>

            {formError && <div className="alert alert-error">{formError}</div>}

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setIsAddModalOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Encrypting & Saving...' : 'Save Account'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
