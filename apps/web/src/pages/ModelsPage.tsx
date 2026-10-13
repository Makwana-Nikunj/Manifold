import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { GatewayModel, ProviderPreset } from '../types.js';
import { isModelFree } from './ProviderDetailPage.js';

export function ModelsPage() {
  const [models, setModels] = useState<GatewayModel[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modal state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [provider, setProvider] = useState('');
  const [modelId, setModelId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [contextLimit, setContextLimit] = useState<number | ''>('');
  const [maxOutputTokens, setMaxOutputTokens] = useState<number | ''>('');
  const [priceInput, setPriceInput] = useState<number | ''>('');
  const [priceOutput, setPriceOutput] = useState<number | ''>('');
  const [capabilities, setCapabilities] = useState({
    chat: true,
    stream: true,
    tools: false,
    vision: false,
  });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [modelList, presetList] = await Promise.all([api.getModels(), api.getPresets()]);
      setModels(modelList);
      setPresets(presetList);
      if (presetList.length > 0 && !provider) {
        setProvider(presetList[0]?.id ?? '');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load models');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!provider || !modelId || !displayName) {
      setFormError('Provider, model ID, and display name are required.');
      return;
    }

    setSaving(true);
    setFormError(null);

    try {
      await api.createModel({
        provider,
        modelId,
        displayName,
        contextLimit: contextLimit === '' ? null : Number(contextLimit),
        maxOutputTokens: maxOutputTokens === '' ? null : Number(maxOutputTokens),
        priceInputPerMtok: priceInput === '' ? null : Number(priceInput),
        priceOutputPerMtok: priceOutput === '' ? null : Number(priceOutput),
        priceCurrency: 'USD',
        capabilities: {
          chat: capabilities.chat,
          stream: capabilities.stream,
          tools: capabilities.tools,
          vision: capabilities.vision,
        },
        enabled: true,
      });

      setIsAddModalOpen(false);
      setModelId('');
      setDisplayName('');
      setContextLimit('');
      setMaxOutputTokens('');
      setPriceInput('');
      setPriceOutput('');
      await fetchData();
    } catch (err: any) {
      setFormError(err.message || 'Failed to create model');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (m: GatewayModel) => {
    try {
      await api.updateModel(m.id, { enabled: !m.enabled });
      setModels((prev) =>
        prev.map((item) => (item.id === m.id ? { ...item, enabled: !item.enabled } : item)),
      );
    } catch (err: any) {
      alert(`Failed to update model: ${err.message}`);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm(`Are you sure you want to delete model "${id}"?`)) return;
    try {
      await api.deleteModel(id);
      setModels((prev) => prev.filter((m) => m.id !== id));
    } catch (err: any) {
      alert(`Failed to delete model: ${err.message}`);
    }
  };

  if (loading) return <LoadingSpinner text="Loading model catalog..." />;
  if (error) return <ErrorState message={error} onRetry={fetchData} />;

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>Model Catalog</h2>
          <p className="page-subtitle">
            Discovered and manually registered upstream model identifiers
          </p>
        </div>
        <button className="btn btn-primary" onClick={() => setIsAddModalOpen(true)}>
          + Add Model
        </button>
      </div>

      {models.length === 0 ? (
        <EmptyState
          title="No models registered"
          message="Sync models from a provider account or add a model identifier manually."
          actionLabel="Add Model Manually"
          onAction={() => setIsAddModalOpen(true)}
        />
      ) : (
        <div className="table-card">
          <table className="data-table">
            <thead>
              <tr>
                <th>Canonical Name</th>
                <th>Display Name</th>
                <th>Context</th>
                <th>Pricing (In / Out)</th>
                <th>Capabilities</th>
                <th>Source</th>
                <th>Enabled</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.id}>
                  <td>
                    <code>{m.id}</code>
                  </td>
                  <td>{m.displayName}</td>
                  <td>{m.contextLimit ? `${(m.contextLimit / 1000).toFixed(0)}k` : '—'}</td>
                  <td>
                    {isModelFree(m) ? (
                      <span className="badge badge-success">Free</span>
                    ) : m.priceInputPerMtok !== null || m.priceOutputPerMtok !== null ? (
                      <div>
                        <strong>
                          ${m.priceInputPerMtok ?? 0} / ${m.priceOutputPerMtok ?? 0}
                        </strong>
                        <div className="meta-text">per Mtok</div>
                      </div>
                    ) : (
                      <span className="badge badge-secondary">unknown</span>
                    )}
                  </td>
                  <td>
                    <div className="badge-group">
                      {m.capabilities.chat !== null && (
                        <span
                          className={`badge ${m.capabilities.chat ? 'badge-success' : 'badge-muted'}`}
                        >
                          chat
                        </span>
                      )}
                      {m.capabilities.stream !== null && (
                        <span
                          className={`badge ${m.capabilities.stream ? 'badge-success' : 'badge-muted'}`}
                        >
                          stream
                        </span>
                      )}
                      {m.capabilities.tools !== null && (
                        <span
                          className={`badge ${m.capabilities.tools ? 'badge-success' : 'badge-muted'}`}
                        >
                          tools
                        </span>
                      )}
                      {m.capabilities.vision !== null && (
                        <span
                          className={`badge ${m.capabilities.vision ? 'badge-success' : 'badge-muted'}`}
                        >
                          vision
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    <span className={`badge badge-source badge-${m.source}`}>{m.source}</span>
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      checked={m.enabled}
                      onChange={() => handleToggleEnabled(m)}
                    />
                  </td>
                  <td>
                    <button className="btn btn-danger btn-xs" onClick={() => handleDelete(m.id)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Add Model Modal */}
      {isAddModalOpen && (
        <Modal title="Add Model Manually" onClose={() => setIsAddModalOpen(false)}>
          <form onSubmit={handleCreate} className="modal-form">
            <div className="form-group">
              <label>Provider</label>
              <select
                className="form-control"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label>Upstream Model ID</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. gpt-4o, claude-3-5-sonnet-20241022"
                value={modelId}
                onChange={(e) => {
                  setModelId(e.target.value);
                  if (!displayName) setDisplayName(e.target.value);
                }}
                required
              />
            </div>

            <div className="form-group">
              <label>Display Name</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. GPT-4o (Omni)"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />
            </div>

            <div className="form-group">
              <label>Context Limit (Tokens)</label>
              <input
                type="number"
                className="form-control"
                placeholder="e.g. 128000"
                value={contextLimit}
                onChange={(e) => setContextLimit(e.target.value ? Number(e.target.value) : '')}
              />
            </div>

            <div className="form-group">
              <label>Max Output Tokens</label>
              <input
                type="number"
                className="form-control"
                placeholder="e.g. 4096 or 16384"
                value={maxOutputTokens}
                onChange={(e) => setMaxOutputTokens(e.target.value ? Number(e.target.value) : '')}
              />
            </div>

            <div className="form-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
              <div className="form-group">
                <label>Input Price ($ / Mtok)</label>
                <input
                  type="number"
                  step="0.0001"
                  className="form-control"
                  placeholder="e.g. 2.50 (leave empty for unknown)"
                  value={priceInput}
                  onChange={(e) => setPriceInput(e.target.value ? Number(e.target.value) : '')}
                />
              </div>
              <div className="form-group">
                <label>Output Price ($ / Mtok)</label>
                <input
                  type="number"
                  step="0.0001"
                  className="form-control"
                  placeholder="e.g. 10.00 (leave empty for unknown)"
                  value={priceOutput}
                  onChange={(e) => setPriceOutput(e.target.value ? Number(e.target.value) : '')}
                />
              </div>
            </div>

            <div className="form-group">
              <label>Verified Capabilities</label>
              <div className="checkbox-row">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={capabilities.chat}
                    onChange={(e) => setCapabilities((p) => ({ ...p, chat: e.target.checked }))}
                  />
                  Chat Completion
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={capabilities.stream}
                    onChange={(e) => setCapabilities((p) => ({ ...p, stream: e.target.checked }))}
                  />
                  Streaming
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={capabilities.tools}
                    onChange={(e) => setCapabilities((p) => ({ ...p, tools: e.target.checked }))}
                  />
                  Tool Calling
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={capabilities.vision}
                    onChange={(e) => setCapabilities((p) => ({ ...p, vision: e.target.checked }))}
                  />
                  Vision
                </label>
              </div>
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
                {saving ? 'Saving...' : 'Add Model'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
