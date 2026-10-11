import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { Combo, GatewayModel, ProviderPreset } from '../types.js';

export function CombosPage() {
  const [combos, setCombos] = useState<Combo[]>([]);
  const [models, setModels] = useState<GatewayModel[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Edit / reorder state
  const [reorderedCandidates, setReorderedCandidates] = useState<
    Record<string, Array<{ provider: string; modelId: string }>>
  >({});
  const [savingReorderId, setSavingReorderId] = useState<string | null>(null);

  // Create combo modal state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [deadlineMs, setDeadlineMs] = useState(60000);
  const [ttftTimeoutMs, setTtftTimeoutMs] = useState(15000);
  const [allowFallback, setAllowFallback] = useState(true);
  const [selectedCandidates, setSelectedCandidates] = useState<
    Array<{ provider: string; modelId: string }>
  >([]);
  const [candidateToAdd, setCandidateToAdd] = useState<{ provider: string; modelId: string }>({
    provider: '',
    modelId: '',
  });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [comboList, modelList, presetList] = await Promise.all([
        api.getCombos(),
        api.getModels(),
        api.getPresets(),
      ]);
      setCombos(comboList);
      setModels(modelList);
      setPresets(presetList);

      // Initialize reordered candidates map
      const initialMap: Record<string, Array<{ provider: string; modelId: string }>> = {};
      for (const c of comboList) {
        initialMap[c.id] = c.candidates.map((cand) => ({
          provider: cand.provider,
          modelId: cand.modelId,
        }));
      }
      setReorderedCandidates(initialMap);

      if (presetList.length > 0 && modelList.length > 0) {
        setCandidateToAdd({
          provider: modelList[0]?.provider ?? presetList[0]?.id ?? 'openai',
          modelId: modelList[0]?.modelId ?? 'gpt-4o',
        });
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load combos');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData();
  }, []);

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
    if (!candidateToAdd.provider || !candidateToAdd.modelId) return;
    setSelectedCandidates((prev) => [...prev, { ...candidateToAdd }]);
  };

  const handleRemoveCandidateFromDraft = (index: number) => {
    setSelectedCandidates((prev) => prev.filter((_, i) => i !== index));
  };

  const handleCreateCombo = async (e: React.FormEvent) => {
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
      await api.createCombo({
        name: name.trim(),
        description: description.trim() || null,
        enabled: true,
        policy: {
          maxAttempts,
          deadlineMs,
          ttftTimeoutMs,
          allowFallback,
          requiredCapabilities: ['chat'],
          allowUnknownCapabilities: true,
        },
        candidates: selectedCandidates,
      });

      setIsCreateModalOpen(false);
      setName('');
      setDescription('');
      setSelectedCandidates([]);
      await fetchData();
    } catch (err: any) {
      setFormError(err.message || 'Failed to create combo');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCombo = async (id: string, comboName: string) => {
    if (!confirm(`Are you sure you want to delete combo "combo/${comboName}"?`)) return;
    try {
      await api.deleteCombo(id);
      setCombos((prev) => prev.filter((c) => c.id !== id));
    } catch (err: any) {
      alert(`Failed to delete combo: ${err.message}`);
    }
  };

  if (loading) return <LoadingSpinner text="Loading combos..." />;
  if (error) return <ErrorState message={error} onRetry={fetchData} />;

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>Combos & Routing Chains</h2>
          <p className="page-subtitle">
            Named multi-provider fallback chains with atomic priority ordering
          </p>
        </div>
        <button className="btn btn-primary" onClick={() => setIsCreateModalOpen(true)}>
          + Create Combo
        </button>
      </div>

      {combos.length === 0 ? (
        <EmptyState
          title="No combos defined"
          message="Create a named combo (e.g. combo/default or combo/fast) to configure priority fallback across models."
          actionLabel="Create Combo"
          onAction={() => setIsCreateModalOpen(true)}
        />
      ) : (
        <div className="combos-list">
          {combos.map((combo) => {
            const currentCandidates = reorderedCandidates[combo.id] || [];
            const originalCandidates = combo.candidates;
            const hasChangedOrder =
              JSON.stringify(currentCandidates) !==
              JSON.stringify(
                originalCandidates.map((c) => ({ provider: c.provider, modelId: c.modelId })),
              );

            return (
              <div key={combo.id} className="combo-card">
                <div className="combo-card-header">
                  <div>
                    <div className="combo-title-row">
                      <span className="combo-badge">combo/{combo.name}</span>
                      <span
                        className={`status-pill ${combo.enabled ? 'status-healthy' : 'status-disabled'}`}
                      >
                        {combo.enabled ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    {combo.description && <p className="combo-description">{combo.description}</p>}
                  </div>

                  <div className="btn-group">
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
                </div>

                {/* Candidate fallback chain */}
                <div className="candidates-list">
                  <h4 className="candidates-title">Fallback Chain (Evaluated top to bottom)</h4>
                  {currentCandidates.map((cand, idx) => (
                    <div key={`${cand.provider}-${cand.modelId}-${idx}`} className="candidate-row">
                      <span className="candidate-rank">#{idx + 1}</span>
                      <div className="candidate-info">
                        <strong>{cand.provider}</strong>
                        <span className="candidate-model">{cand.modelId}</span>
                      </div>
                      <div className="candidate-actions">
                        <button
                          className="btn btn-ghost btn-xs"
                          disabled={idx === 0}
                          onClick={() => moveCandidate(combo.id, idx, 'up')}
                          title="Move candidate up in priority"
                        >
                          ▲
                        </button>
                        <button
                          className="btn btn-ghost btn-xs"
                          disabled={idx === currentCandidates.length - 1}
                          onClick={() => moveCandidate(combo.id, idx, 'down')}
                          title="Move candidate down in priority"
                        >
                          ▼
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Combo Modal */}
      {isCreateModalOpen && (
        <Modal title="Create Fallback Combo" onClose={() => setIsCreateModalOpen(false)}>
          <form onSubmit={handleCreateCombo} className="modal-form">
            <div className="form-group">
              <label>Combo Name (Resolves as combo/&lt;name&gt;)</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. default, reasoning, code"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>

            <div className="form-group">
              <label>Description (Optional)</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. Primary coding fallback with Groq failover"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="form-row">
              <div className="form-group">
                <label>Max Attempts</label>
                <input
                  type="number"
                  className="form-control"
                  min="1"
                  max="10"
                  value={maxAttempts}
                  onChange={(e) => setMaxAttempts(Number(e.target.value))}
                />
              </div>
              <div className="form-group">
                <label>TTFT Timeout (ms)</label>
                <input
                  type="number"
                  className="form-control"
                  step="1000"
                  value={ttftTimeoutMs}
                  onChange={(e) => setTtftTimeoutMs(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="form-group">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={allowFallback}
                  onChange={(e) => setAllowFallback(e.target.checked)}
                />
                Allow candidate fallback before stream commit
              </label>
            </div>

            {/* Candidate Selector */}
            <div className="form-group">
              <label>Add Candidate Model</label>
              <div className="candidate-picker-row">
                <select
                  className="form-control"
                  value={`${candidateToAdd.provider}:::${candidateToAdd.modelId}`}
                  onChange={(e) => {
                    const [p, m] = e.target.value.split(':::');
                    setCandidateToAdd({ provider: p || 'openai', modelId: m || 'gpt-4o' });
                  }}
                >
                  {models.map((m) => (
                    <option key={m.id} value={`${m.provider}:::${m.modelId}`}>
                      {m.provider} — {m.displayName} ({m.modelId})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleAddCandidateToDraft}
                >
                  + Add
                </button>
              </div>
            </div>

            {/* Draft Candidates List */}
            {selectedCandidates.length > 0 && (
              <div className="draft-candidates">
                <span className="draft-label">
                  Configured Candidates ({selectedCandidates.length}):
                </span>
                {selectedCandidates.map((cand, idx) => (
                  <div key={idx} className="draft-candidate-item">
                    <span>
                      #{idx + 1}: <strong>{cand.provider}</strong> / {cand.modelId}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs text-danger"
                      onClick={() => handleRemoveCandidateFromDraft(idx)}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}

            {formError && <div className="alert alert-error">{formError}</div>}

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setIsCreateModalOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Creating...' : 'Create Combo'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
