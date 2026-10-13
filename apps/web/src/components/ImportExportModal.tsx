import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal } from './Modal.js';
import type { Combo, GatewayModel, ProviderAccount } from '../types.js';

interface ImportExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

interface ExportPayload {
  exportVersion: 1;
  exportedAt: string;
  source: string;
  note: string;
  customModels: Array<{
    provider: string;
    modelId: string;
    displayName: string;
    apiFormat?: string;
    supportedEndpoints?: string[];
    capabilities: any;
    contextLimit?: number | null;
    maxOutputTokens?: number | null;
  }>;
  combos: Array<{
    name: string;
    description: string | null;
    enabled: boolean;
    policy: any;
    candidates: Array<{ provider: string; modelId: string }>;
  }>;
  providerSettings: Record<string, {
    autoFetchModels: boolean;
    autoSyncModels: boolean;
    autoHideFailedModels: boolean;
  }>;
  accountsSummary: Array<{
    provider: string;
    label: string;
    priority: number;
    authType?: string;
  }>;
}

export function ImportExportModal({ isOpen, onClose, onSuccess }: ImportExportModalProps) {
  const [activeTab, setActiveTab] = useState<'export' | 'import'>('export');
  const [loadingExport, setLoadingExport] = useState(false);
  const [exportJson, setExportJson] = useState<string>('');
  const [copied, setCopied] = useState(false);

  // Import states
  const [importText, setImportText] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedPayload, setParsedPayload] = useState<ExportPayload | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<{ success: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setApplyResult(null);
    setParseError(null);
    if (activeTab === 'export') {
      void loadExportData();
    }
  }, [isOpen, activeTab]);

  const loadExportData = async () => {
    setLoadingExport(true);
    try {
      const [models, combos, accounts] = await Promise.all([
        api.getModels().catch(() => [] as GatewayModel[]),
        api.getCombos().catch(() => [] as Combo[]),
        api.getProviders().catch(() => [] as ProviderAccount[]),
      ]);

      const customModels = models
        .filter((m) => m.source === 'custom')
        .map((m) => ({
          provider: m.provider,
          modelId: m.modelId,
          displayName: m.displayName,
          apiFormat: m.apiFormat,
          supportedEndpoints: m.supportedEndpoints,
          capabilities: m.capabilities,
          contextLimit: m.contextLimit,
          maxOutputTokens: m.maxOutputTokens,
        }));

      const cleanCombos = combos.map((c) => ({
        name: c.name,
        description: c.description,
        enabled: c.enabled,
        policy: c.policy,
        candidates: (c.candidates || []).map((cand) => ({
          provider: cand.provider,
          modelId: cand.modelId,
        })),
      }));

      // Non-secret accounts export: Strip API keys, tokens, cookies! Connections arrive disabled upon import (R-53)
      const accountsSummary = accounts.map((a) => ({
        provider: a.provider,
        label: a.label,
        priority: a.priority,
        authType: a.authType,
      }));

      const payload: ExportPayload = {
        exportVersion: 1,
        exportedAt: new Date().toISOString(),
        source: 'Manifold AI Gateway',
        note: 'Non-secret configuration export. Zero API keys, passwords, or tokens included.',
        customModels,
        combos: cleanCombos,
        providerSettings: {},
        accountsSummary,
      };

      setExportJson(JSON.stringify(payload, null, 2));
    } catch (err: any) {
      setExportJson(JSON.stringify({ error: err.message || 'Failed to export configuration' }, null, 2));
    } finally {
      setLoadingExport(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(exportJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
    }
  };

  const handleDownload = () => {
    const blob = new Blob([exportJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `manifold-config-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleInspectImport = () => {
    setParseError(null);
    setParsedPayload(null);
    setApplyResult(null);

    if (!importText.trim()) {
      setParseError('Please paste JSON configuration content.');
      return;
    }

    try {
      const data = JSON.parse(importText);
      if (!data || typeof data !== 'object') {
        throw new Error('Root JSON value must be an object');
      }

      // Check if credentials accidentally included
      const text = JSON.stringify(data).toLowerCase();
      if (text.includes('sk-') || text.includes('bearer ') || text.includes('apikey') && data.apiKey) {
        setParseError('Security Warning (R-53): Configuration appears to contain secret keys. Remove secrets before importing.');
        return;
      }

      setParsedPayload(data as ExportPayload);
    } catch (e: any) {
      setParseError(`Invalid JSON: ${e.message}`);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      setImportText(content);
    };
    reader.readAsText(file);
  };

  const handleApplyImport = async () => {
    if (!parsedPayload) return;
    setIsApplying(true);
    setApplyResult(null);

    let createdModels = 0;
    let createdCombos = 0;
    let createdAccounts = 0;
    const errors: string[] = [];

    try {
      // 1. Custom models
      if (Array.isArray(parsedPayload.customModels)) {
        for (const m of parsedPayload.customModels) {
          try {
            await api.createCustomModel({
              provider: m.provider,
              modelId: m.modelId,
              displayName: m.displayName,
              apiFormat: m.apiFormat,
              endpoints: (m.supportedEndpoints as any) || ['chat'],
              vision: Boolean(m.capabilities?.vision),
              contextLimit: m.contextLimit || undefined,
              maxOutputTokens: m.maxOutputTokens || undefined,
            });
            createdModels++;
          } catch (e: any) {
            // If already exists or collided, record warning
            errors.push(`Model ${m.provider}/${m.modelId}: ${e.message}`);
          }
        }
      }

      // 2. Combos
      if (Array.isArray(parsedPayload.combos)) {
        for (const c of parsedPayload.combos) {
          try {
            await api.createCombo({
              name: c.name,
              description: c.description,
              enabled: c.enabled ?? true,
              policy: c.policy || {
                maxAttempts: 3,
                deadlineMs: 60000,
                ttftTimeoutMs: 15000,
                allowFallback: true,
                requiredCapabilities: [],
                allowUnknownCapabilities: true,
              },
              candidates: c.candidates || [],
            });
            createdCombos++;
          } catch (e: any) {
            errors.push(`Combo ${c.name}: ${e.message}`);
          }
        }
      }

      // 3. Provider accounts placeholder (arrive disabled, without secrets - R-53)
      if (Array.isArray(parsedPayload.accountsSummary)) {
        for (const a of parsedPayload.accountsSummary) {
          try {
            await api.createProvider({
              provider: a.provider,
              label: `${a.label} (Imported)`,
              priority: a.priority || 1,
              enabled: false, // Must arrive disabled
              authType: a.authType || 'api_key',
            });
            createdAccounts++;
          } catch (e: any) {
            errors.push(`Account ${a.provider} (${a.label}): ${e.message}`);
          }
        }
      }

      const summaryMsg = `Import completed! Created ${createdModels} custom models, ${createdCombos} combos, ${createdAccounts} disabled connection placeholders.${
        errors.length > 0 ? ` (${errors.length} skipped or collided)` : ''
      }`;

      setApplyResult({ success: true, message: summaryMsg });
      onSuccess?.();
    } catch (err: any) {
      setApplyResult({ success: false, message: `Import failed: ${err.message}` });
    } finally {
      setIsApplying(false);
    }
  };

  if (!isOpen) return null;

  return (
    <Modal title="Configuration Import / Export" onClose={onClose}>
      <div className="import-export-modal-content">
        <div className="tab-buttons" style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
          <button
            type="button"
            className={`btn ${activeTab === 'export' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setActiveTab('export')}
          >
            Export Non-Secret Config
          </button>
          <button
            type="button"
            className={`btn ${activeTab === 'import' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setActiveTab('import')}
          >
            Import Config
          </button>
        </div>

        {activeTab === 'export' && (
          <div className="export-panel">
            <div className="notice-banner" style={{ background: 'var(--surface-sunken)', padding: '12px', borderRadius: '6px', marginBottom: '12px' }}>
              <div style={{ fontWeight: 600, color: 'var(--success-color, #10b981)', marginBottom: '4px' }}>
                ✓ Safe for Sharing (Rule R-53)
              </div>
              <div style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
                This file contains custom models, combo routing rules, and account priorities. All secrets, API keys, and session tokens are strictly excluded.
              </div>
            </div>

            {loadingExport ? (
              <div style={{ padding: '24px', textAlign: 'center' }}>Generating non-secret export...</div>
            ) : (
              <>
                <textarea
                  readOnly
                  rows={12}
                  style={{ width: '100%', fontFamily: 'monospace', fontSize: '12px', padding: '8px', borderRadius: '6px', background: 'var(--bg-inset)', border: '1px solid var(--border-color)', resize: 'vertical' }}
                  value={exportJson}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                  <button type="button" className="btn btn-secondary" onClick={handleCopy}>
                    {copied ? '✓ Copied' : 'Copy JSON'}
                  </button>
                  <button type="button" className="btn btn-primary" onClick={handleDownload}>
                    Download .json File
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'import' && (
          <div className="import-panel">
            <div className="notice-banner" style={{ background: 'var(--surface-sunken)', padding: '12px', borderRadius: '6px', marginBottom: '12px' }}>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
                Additive Configuration Import (Rule R-53)
              </div>
              <div style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
                Imports custom models, combos, and connection configurations. Imported connections arrive in a <strong>disabled</strong> state and require you to enter credentials manually.
              </div>
            </div>

            <div style={{ marginBottom: '12px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 500, marginBottom: '6px' }}>
                Upload JSON File or Paste Below
              </label>
              <input type="file" accept=".json" onChange={handleFileUpload} style={{ marginBottom: '8px', fontSize: '13px' }} />
              <textarea
                rows={7}
                placeholder="Paste exported JSON here..."
                style={{ width: '100%', fontFamily: 'monospace', fontSize: '12px', padding: '8px', borderRadius: '6px', background: 'var(--bg-inset)', border: '1px solid var(--border-color)' }}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
              <button type="button" className="btn btn-secondary" onClick={handleInspectImport}>
                Inspect & Preview
              </button>
            </div>

            {parseError && (
              <div style={{ color: 'var(--error-color, #ef4444)', padding: '8px', background: 'rgba(239, 68, 68, 0.1)', borderRadius: '6px', marginBottom: '12px', fontSize: '13px' }}>
                {parseError}
              </div>
            )}

            {parsedPayload && (
              <div className="preview-box" style={{ background: 'var(--surface-card)', border: '1px solid var(--border-color)', borderRadius: '6px', padding: '12px', marginBottom: '12px' }}>
                <h4 style={{ margin: '0 0 8px 0', fontSize: '14px' }}>Preview Import Payload</h4>
                <ul style={{ margin: 0, paddingLeft: '20px', fontSize: '13px' }}>
                  <li>Custom Models to add: <strong>{parsedPayload.customModels?.length || 0}</strong></li>
                  <li>Combos to configure: <strong>{parsedPayload.combos?.length || 0}</strong></li>
                  <li>Disabled account placeholders: <strong>{parsedPayload.accountsSummary?.length || 0}</strong></li>
                </ul>

                <div style={{ marginTop: '12px' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={isApplying}
                    onClick={() => void handleApplyImport()}
                  >
                    {isApplying ? 'Applying Configuration...' : 'Confirm & Apply Import'}
                  </button>
                </div>
              </div>
            )}

            {applyResult && (
              <div
                style={{
                  padding: '10px',
                  borderRadius: '6px',
                  fontSize: '13px',
                  background: applyResult.success ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
                  color: applyResult.success ? 'var(--success-color, #10b981)' : 'var(--error-color, #ef4444)',
                }}
              >
                {applyResult.message}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
