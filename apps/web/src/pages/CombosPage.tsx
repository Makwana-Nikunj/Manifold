import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { Combo, GatewayModel, ProviderPreset } from '../types.js';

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

export function CombosPage() {
  const [combos, setCombos] = useState<Combo[]>([]);
  const [models, setModels] = useState<GatewayModel[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Edit / reorder state
  const [reorderedCandidates, setReorderedCandidates] = useState<
    Record<string, Array<{ provider: string; modelId: string; group?: string; weight?: number | null }>>
  >({});
  const [savingReorderId, setSavingReorderId] = useState<string | null>(null);

  // Create combo modal state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [strategy, setStrategy] = useState('fallback');
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [deadlineMs, setDeadlineMs] = useState(60000);
  const [ttftTimeoutMs, setTtftTimeoutMs] = useState(15000);
  const [allowFallback, setAllowFallback] = useState(true);
  const [selectedCandidates, setSelectedCandidates] = useState<
    Array<{ provider: string; modelId: string; group: string; weight: number }>
  >([]);
  const [candidateToAdd, setCandidateToAdd] = useState<{ provider: string; modelId: string }>({
    provider: '',
    modelId: '',
  });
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
      const initialMap: Record<
        string,
        Array<{ provider: string; modelId: string; group?: string; weight?: number | null }>
      > = {};
      for (const c of comboList) {
        initialMap[c.id] = c.candidates.map((cand) => ({
          provider: cand.provider,
          modelId: cand.modelId,
          group: cand.group,
          weight: cand.weight,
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
    setSelectedCandidates((prev) => [
      ...prev,
      {
        provider: candidateToAdd.provider,
        modelId: candidateToAdd.modelId,
        group: candidateGroup.trim() || 'main',
        weight: Math.max(1, Math.min(1000, Number(candidateWeight) || 1)),
      },
    ]);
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

      await api.createCombo({
        name: name.trim(),
        description: description.trim() || null,
        enabled: true,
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
        candidates: selectedCandidates,
      } as any);

      setIsCreateModalOpen(false);
      setName('');
      setDescription('');
      setStrategy('fallback');
      setMaxCostPerRequest('');
      setMaxCostPerWindow('');
      setMaxTokensPerRequest('');
      setMaxTokensPerWindow('');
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
        <button className="btn btn-primary" onClick={() => setIsCreateModalOpen(true)}>
          + Create Virtual Model
        </button>
      </div>

      {combos.length === 0 ? (
        <EmptyState
          title="No virtual models defined"
          message="Create a named combo (e.g. combo/default, combo/weighted or combo/smart) to configure routing across models."
          actionLabel="Create Virtual Model"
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
                      <span className="combo-badge">combo/{combo.name}</span>
                      <span className="strategy-badge">{combo.strategy || 'fallback'}</span>
                      <span
                        className={`status-pill ${combo.enabled ? 'status-healthy' : 'status-disabled'}`}
                      >
                        {combo.enabled ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    {combo.description && <p className="combo-description">{combo.description}</p>}
                  </div>

                  <div className="btn-group">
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
                  {currentCandidates.map((cand, idx) => (
                    <div key={`${cand.provider}-${cand.modelId}-${idx}`} className="candidate-row">
                      <span className="candidate-rank">#{idx + 1}</span>
                      <div className="candidate-info">
                        <strong>{cand.provider}</strong>
                        <span className="candidate-model">{cand.modelId}</span>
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
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Plan Preview / Explain Modal */}
      {explainCombo && (
        <Modal
          title={`Routing Plan Preview — combo/${explainCombo.name}`}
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

      {/* Create Combo Modal */}
      {isCreateModalOpen && (
        <Modal title="Create Virtual Model" onClose={() => setIsCreateModalOpen(false)}>
          <form onSubmit={handleCreateCombo} className="modal-form">
            <div className="form-group">
              <label>Virtual Model Name (Resolves as combo/&lt;name&gt;)</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. default, reasoning, smart-router"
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
                placeholder="e.g. Smart high-availability model for code generation"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            {/* Strategy Selector */}
            <div className="form-group">
              <label>Routing Strategy</label>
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
              <span className="form-help">
                All Tier 1 strategies return standard OpenAI-compatible completions and inherit automatic fallbacks and cooldown isolation.
              </span>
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
                <label>Global Deadline (ms)</label>
                <input
                  type="number"
                  className="form-control"
                  step="5000"
                  value={deadlineMs}
                  onChange={(e) => setDeadlineMs(Number(e.target.value))}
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

            {/* Budget & Limits Panel (§6.5, §6.6, Task 11.2) */}
            <div className="form-group" style={{ background: 'rgba(255,255,255,0.02)', padding: '0.75rem', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.06)' }}>
              <label style={{ fontWeight: 'bold', marginBottom: '0.5rem', display: 'block' }}>
                Pre-Spend Budgets & Policies (Optional)
              </label>

              <div className="form-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', marginBottom: '0.5rem' }}>
                <div>
                  <label className="meta-text">Max Cost / Request ($)</label>
                  <input
                    type="number"
                    step="0.001"
                    className="form-control form-control-sm"
                    placeholder="e.g. 0.05"
                    value={maxCostPerRequest}
                    onChange={(e) => setMaxCostPerRequest(e.target.value ? Number(e.target.value) : '')}
                  />
                </div>
                <div>
                  <label className="meta-text">Max Cost / Window ($)</label>
                  <input
                    type="number"
                    step="0.01"
                    className="form-control form-control-sm"
                    placeholder="e.g. 5.00"
                    value={maxCostPerWindow}
                    onChange={(e) => setMaxCostPerWindow(e.target.value ? Number(e.target.value) : '')}
                  />
                </div>
              </div>

              <div className="form-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', marginBottom: '0.5rem' }}>
                <div>
                  <label className="meta-text">Max Tokens / Request</label>
                  <input
                    type="number"
                    className="form-control form-control-sm"
                    placeholder="e.g. 8192"
                    value={maxTokensPerRequest}
                    onChange={(e) => setMaxTokensPerRequest(e.target.value ? Number(e.target.value) : '')}
                  />
                </div>
                <div>
                  <label className="meta-text">Max Tokens / Window</label>
                  <input
                    type="number"
                    className="form-control form-control-sm"
                    placeholder="e.g. 50000"
                    value={maxTokensPerWindow}
                    onChange={(e) => setMaxTokensPerWindow(e.target.value ? Number(e.target.value) : '')}
                  />
                </div>
              </div>

              <div className="form-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div>
                  <label className="meta-text">Window Duration (seconds)</label>
                  <input
                    type="number"
                    className="form-control form-control-sm"
                    value={windowSeconds}
                    onChange={(e) => setWindowSeconds(Number(e.target.value))}
                  />
                </div>
                <div>
                  <label className="meta-text">On Unknown Price</label>
                  <select
                    className="form-control form-control-sm"
                    value={onUnknownPrice}
                    onChange={(e) => setOnUnknownPrice(e.target.value as any)}
                  >
                    <option value="block">block (Default: reject if unpriced)</option>
                    <option value="allow_and_flag">allow_and_flag (Proceed flagged)</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Candidate Selector */}
            <div className="form-group">
              <label>Add Candidate Model</label>
              <div className="candidate-picker-row" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <select
                  className="form-control"
                  style={{ flex: 2, minWidth: '220px' }}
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

                <input
                  type="text"
                  className="form-control"
                  style={{ flex: 1, minWidth: '90px' }}
                  placeholder="Group (main)"
                  value={candidateGroup}
                  onChange={(e) => setCandidateGroup(e.target.value)}
                  title="Target group for smart routing rules (default: main)"
                />

                <input
                  type="number"
                  className="form-control"
                  style={{ width: '90px' }}
                  min="1"
                  max="1000"
                  placeholder="Weight"
                  value={candidateWeight}
                  onChange={(e) => setCandidateWeight(Number(e.target.value))}
                  title="Weight (1-1000) for weighted round-robin"
                />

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
                      <span className="candidate-meta-tag" style={{ marginLeft: '0.5rem' }}>
                        group: {cand.group}
                      </span>
                      {cand.weight > 1 && (
                        <span className="candidate-meta-tag" style={{ marginLeft: '0.35rem' }}>
                          weight: {cand.weight}
                        </span>
                      )}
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
                {saving ? 'Creating...' : 'Create Virtual Model'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
