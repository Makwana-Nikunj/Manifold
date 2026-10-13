import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal } from './Modal.js';
import type { ProviderPreset } from '../types.js';

interface OnboardingWizardProps {
  isOpen: boolean;
  onClose: () => void;
  presets?: ProviderPreset[];
  onComplete?: (presetId: string) => void;
}

type Goal = 'free' | 'paygo' | 'selfhosted';

export function OnboardingWizard({
  isOpen,
  onClose,
  presets: initialPresets,
  onComplete,
}: OnboardingWizardProps) {
  const [step, setStep] = useState<number>(1);
  const [goal, setGoal] = useState<Goal>('free');
  const [presets, setPresets] = useState<ProviderPreset[]>(initialPresets || []);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [label, setLabel] = useState<string>('');
  const [apiKey, setApiKey] = useState<string>('');
  const [createdAccountId, setCreatedAccountId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (!initialPresets || initialPresets.length === 0) {
      void api.getPresets().then((data) => setPresets(data)).catch(() => {});
    } else {
      setPresets(initialPresets);
    }
  }, [isOpen, initialPresets]);

  // Test state
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ status: string; latencyMs?: number; error?: string } | null>(null);

  // Models state
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [savingModels, setSavingModels] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const currentPreset = presets.find((p) => p.id === selectedPresetId);

  // Filter presets by goal
  const filteredPresets = presets.filter((p) => {
    if (goal === 'free') return p.tags.includes('free_tier');
    if (goal === 'selfhosted') return p.category === 'local' || p.category === 'compatible';
    return p.category === 'api_key';
  });

  const handleCreateConnection = async () => {
    if (!currentPreset) return;
    setErrorMsg(null);
    try {
      const res = await api.createProvider({
        provider: currentPreset.id,
        label: label.trim() || `${currentPreset.displayName} Account`,
        apiKey: apiKey.trim(),
        priority: 10,
        enabled: true,
      });
      setCreatedAccountId(res.id);
      setSelectedModels(currentPreset.suggestedModels || []);
      setStep(4);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to save provider account');
    }
  };

  const handleTestConnection = async () => {
    if (!createdAccountId) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testProvider(createdAccountId);
      setTestResult(res);
    } catch (err: any) {
      setTestResult({ status: 'failed', error: err.message });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveModels = async () => {
    if (!currentPreset) return;
    setSavingModels(true);
    try {
      for (const mId of selectedModels) {
        await api.createModel({
          provider: currentPreset.id,
          modelId: mId,
          displayName: mId,
          capabilities: { chat: true, stream: true, tools: true, vision: null },
          enabled: true,
        });
      }
      setStep(6);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to register selected models');
    } finally {
      setSavingModels(false);
    }
  };

  const exampleCurl = `curl -X POST http://localhost:3000/v1/chat/completions \\
  -H "Authorization: Bearer gw_dev_admin_key..." \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${selectedModels[0] || 'gpt-4o'}",
    "messages": [{"role": "user", "content": "Hello from Manifold Gateway!"}]
  }'`;

  return (
    <Modal title="Onboarding Wizard — Connect an AI Provider" onClose={onClose}>
      <div className="wizard-container">
        {/* Step progress pills */}
        <div className="wizard-steps-indicator">
          <div className={`wizard-step-pill ${step >= 1 ? 'active' : ''}`}>1. Goal</div>
          <div className={`wizard-step-pill ${step >= 2 ? 'active' : ''}`}>2. Provider</div>
          <div className={`wizard-step-pill ${step >= 3 ? 'active' : ''}`}>3. Credentials</div>
          <div className={`wizard-step-pill ${step >= 4 ? 'active' : ''}`}>4. Test</div>
          <div className={`wizard-step-pill ${step >= 5 ? 'active' : ''}`}>5. Models</div>
          <div className={`wizard-step-pill ${step >= 6 ? 'active' : ''}`}>6. Use It</div>
        </div>

        {errorMsg && <div className="alert alert-danger" style={{ marginBottom: '1rem' }}>{errorMsg}</div>}

        {/* Step 1: Goal */}
        {step === 1 && (
          <div className="wizard-step-content">
            <h3>Step 1: Choose your connection goal</h3>
            <p className="text-muted" style={{ marginBottom: '1.25rem' }}>
              Select what kind of AI model capacity you want to add to your gateway.
            </p>
            <div className="wizard-cards-grid">
              <div
                className={`wizard-card ${goal === 'free' ? 'selected' : ''}`}
                onClick={() => setGoal('free')}
              >
                <div className="wizard-card-icon">🎁</div>
                <h4>Free Tier Providers</h4>
                <p>Providers offering reported free tier allowances (Groq, Gemini, Cohere, Cerebras, OpenRouter).</p>
              </div>
              <div
                className={`wizard-card ${goal === 'paygo' ? 'selected' : ''}`}
                onClick={() => setGoal('paygo')}
              >
                <div className="wizard-card-icon">⚡</div>
                <h4>Pay-As-You-Go Frontier</h4>
                <p>Top-tier frontier intelligence APIs (OpenAI, Anthropic Claude, DeepSeek, Mistral, xAI).</p>
              </div>
              <div
                className={`wizard-card ${goal === 'selfhosted' ? 'selected' : ''}`}
                onClick={() => setGoal('selfhosted')}
              >
                <div className="wizard-card-icon">🏠</div>
                <h4>Local / Self-Hosted</h4>
                <p>Local private engines (Ollama, vLLM, LM Studio) or custom OpenAI-compatible proxies.</p>
              </div>
            </div>
            <div className="wizard-footer">
              <button className="btn btn-primary" onClick={() => setStep(2)}>
                Continue to Provider Selection →
              </button>
            </div>
          </div>
        )}

        {/* Step 2: Choose Provider */}
        {step === 2 && (
          <div className="wizard-step-content">
            <h3>Step 2: Select a provider</h3>
            <p className="text-muted" style={{ marginBottom: '1rem' }}>
              Showing {filteredPresets.length} available providers for your selected goal.
            </p>
            <div className="wizard-provider-grid">
              {filteredPresets.map((p) => (
                <div
                  key={p.id}
                  className={`wizard-provider-item ${selectedPresetId === p.id ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedPresetId(p.id);
                    setLabel(`${p.displayName} Connection`);
                  }}
                >
                  <div className="wizard-provider-icon">{p.displayName.slice(0, 2).toUpperCase()}</div>
                  <div className="wizard-provider-meta">
                    <span className="wizard-provider-title">{p.displayName}</span>
                    <span className="wizard-provider-desc">{p.description}</span>
                  </div>
                  {p.tags.includes('free_tier') && <span className="badge badge-success badge-xs">Free Tier</span>}
                </div>
              ))}
            </div>
            <div className="wizard-footer">
              <button className="btn btn-outline" onClick={() => setStep(1)}>
                ← Back
              </button>
              <button
                className="btn btn-primary"
                disabled={!selectedPresetId}
                onClick={() => setStep(3)}
              >
                Configure Credentials →
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Connect Credentials */}
        {step === 3 && currentPreset && (
          <div className="wizard-step-content">
            <h3>Step 3: Connect {currentPreset.displayName}</h3>
            <p className="text-muted" style={{ marginBottom: '1.25rem' }}>
              Your credentials are write-only and encrypted at rest with AES-256-GCM.
            </p>
            <div className="form-group">
              <label>Connection Label</label>
              <input
                type="text"
                className="form-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="My API Key"
              />
            </div>
            {currentPreset.authType !== 'none' && (
              <div className="form-group">
                <label>
                  {currentPreset.credentialFields[0]?.label || 'API Key / Secret'} (Required)
                </label>
                <input
                  type="password"
                  className="form-input"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={currentPreset.credentialFields[0]?.placeholder || 'Enter secret key...'}
                  autoFocus
                />
                <span className="form-help">
                  {currentPreset.credentialFields[0]?.description ||
                    'Credentials are write-only and never exposed to clients.'}
                </span>
              </div>
            )}
            <div className="wizard-footer">
              <button className="btn btn-outline" onClick={() => setStep(2)}>
                ← Back
              </button>
              <button
                className="btn btn-primary"
                disabled={currentPreset.authType !== 'none' && !apiKey.trim()}
                onClick={handleCreateConnection}
              >
                Save & Proceed to Test →
              </button>
            </div>
          </div>
        )}

        {/* Step 4: Test Connection */}
        {step === 4 && (
          <div className="wizard-step-content">
            <h3>Step 4: Test provider connection</h3>
            <p className="text-muted" style={{ marginBottom: '1.25rem' }}>
              We'll perform a cost-free model listing check to verify network reachability and authentication.
            </p>
            <div className="test-action-card">
              <button
                className="btn btn-primary btn-lg"
                disabled={testing}
                onClick={handleTestConnection}
              >
                {testing ? 'Testing connection...' : '▶ Run Connection Test'}
              </button>
              {testResult && (
                <div
                  className={`test-result-badge ${testResult.status === 'healthy' ? 'success' : 'danger'}`}
                  style={{ marginTop: '1rem' }}
                >
                  <span>Status: <strong>{testResult.status.toUpperCase()}</strong></span>
                  {testResult.latencyMs !== undefined && <span> ({testResult.latencyMs}ms)</span>}
                  {testResult.error && <p className="text-danger" style={{ marginTop: '0.4rem' }}>{testResult.error}</p>}
                </div>
              )}
            </div>
            <div className="wizard-footer">
              <button className="btn btn-outline" onClick={() => setStep(3)}>
                ← Back
              </button>
              <button className="btn btn-primary" onClick={() => setStep(5)}>
                Proceed to Model Selection →
              </button>
            </div>
          </div>
        )}

        {/* Step 5: Choose Models */}
        {step === 5 && currentPreset && (
          <div className="wizard-step-content">
            <h3>Step 5: Select models to activate</h3>
            <p className="text-muted" style={{ marginBottom: '1rem' }}>
              Choose which models from {currentPreset.displayName} to make visible in your gateway catalog.
            </p>
            <div className="modal-models-list">
              {(currentPreset.suggestedModels || []).map((mId) => (
                <div key={mId} className="modal-model-item">
                  <label className="modal-model-label">
                    <input
                      type="checkbox"
                      checked={selectedModels.includes(mId)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedModels((prev) => [...prev, mId]);
                        } else {
                          setSelectedModels((prev) => prev.filter((id) => id !== mId));
                        }
                      }}
                    />
                    <span>{mId}</span>
                  </label>
                </div>
              ))}
            </div>
            <div className="wizard-footer">
              <button className="btn btn-outline" onClick={() => setStep(4)}>
                ← Back
              </button>
              <button
                className="btn btn-primary"
                disabled={savingModels}
                onClick={handleSaveModels}
              >
                {savingModels ? 'Activating...' : 'Finish Setup →'}
              </button>
            </div>
          </div>
        )}

        {/* Step 6: Use It */}
        {step === 6 && (
          <div className="wizard-step-content">
            <div className="wizard-success-header">
              <span style={{ fontSize: '2.5rem' }}>🎉</span>
              <h3>Setup Complete!</h3>
              <p className="text-muted">
                Your provider is connected and its models are now routed through Manifold.
              </p>
            </div>
            <div className="code-example-block">
              <div className="code-example-title">Example OpenAI-Compatible Request:</div>
              <pre className="code-snippet">{exampleCurl}</pre>
            </div>
            <div className="wizard-footer">
              <button
                className="btn btn-primary btn-lg"
                onClick={() => {
                  onComplete?.(selectedPresetId);
                  onClose();
                }}
              >
                Go to Provider Dashboard ✓
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
