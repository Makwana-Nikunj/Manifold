import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { SystemSettings } from '../types.js';

export function SettingsPage() {
  const [settings, setSettings] = useState<SystemSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchSettings = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getSettings();
      setSettings(data);
    } catch (err: any) {
      setError(err.message || 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchSettings();
  }, []);

  if (loading) return <LoadingSpinner text="Loading system settings..." />;
  if (error) return <ErrorState message={error} onRetry={fetchSettings} />;

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>Gateway Settings & Metadata</h2>
          <p className="page-subtitle">
            Runtime configuration, encryption version, and persistence parameters
          </p>
        </div>
        <button className="btn btn-secondary btn-sm" onClick={fetchSettings}>
          Refresh
        </button>
      </div>

      <div className="settings-grid">
        {/* Persistence & Versioning */}
        <div className="section-card">
          <h3>Configuration State</h3>
          <div className="meta-list">
            <div className="meta-row">
              <span className="meta-label">Environment</span>
              <span className={`badge badge-env badge-${settings?.environment}`}>
                {settings?.environment.toUpperCase()}
              </span>
            </div>
            <div className="meta-row">
              <span className="meta-label">Config Version</span>
              <code>v{settings?.config_version}</code>
            </div>
            <div className="meta-row">
              <span className="meta-label">Snapshot Version</span>
              <code>v{settings?.snapshot.version}</code>
            </div>
            <div className="meta-row">
              <span className="meta-label">Snapshot Status</span>
              <span
                className={`status-pill ${
                  settings?.snapshot.stale ? 'status-warning' : 'status-healthy'
                }`}
              >
                {settings?.snapshot.stale ? 'Stale' : 'Up to Date'}
              </span>
            </div>
            <div className="meta-row">
              <span className="meta-label">Loaded At</span>
              <span>
                {settings?.snapshot.loadedAt
                  ? new Date(settings.snapshot.loadedAt).toLocaleString()
                  : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Security & Reliability */}
        <div className="section-card">
          <h3>Security & Storage Policies</h3>
          <div className="meta-list">
            <div className="meta-row">
              <span className="meta-label">Credential Encryption</span>
              <span>AES-256-GCM with AAD binding</span>
            </div>
            <div className="meta-row">
              <span className="meta-label">Admin Session TTL</span>
              <span>7 days (HttpOnly; SameSite=Strict; Signed)</span>
            </div>
            <div className="meta-row">
              <span className="meta-label">Max Upstream Slots</span>
              <span>32 concurrent connections</span>
            </div>
            <div className="meta-row">
              <span className="meta-label">Usage Retention</span>
              <span>Batched daily cleanup (30 days default)</span>
            </div>
            <div className="meta-row">
              <span className="meta-label">CSRF Defense</span>
              <span>Strict Origin verification on state mutations</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
