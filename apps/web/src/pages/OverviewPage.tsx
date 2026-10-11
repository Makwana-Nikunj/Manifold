import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { HealthStatus, UsageSummary } from '../types.js';

interface OverviewPageProps {
  onNavigate: (tab: any) => void;
}

export function OverviewPage({ onNavigate }: OverviewPageProps) {
  const [live, setLive] = useState<{ status: string } | null>(null);
  const [ready, setReady] = useState<HealthStatus | null>(null);
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [liveRes, readyRes, summaryRes] = await Promise.all([
        api.getHealthLive().catch(() => ({ status: 'down' })),
        api.getHealthReady().catch(() => ({ status: 'not_ready', reason: 'Unreachable' })),
        api.getUsageSummary().catch(() => null),
      ]);
      setLive(liveRes);
      setReady(readyRes);
      setSummary(summaryRes);
    } catch (err: any) {
      setError(err.message || 'Failed to load system overview');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData();
  }, []);

  if (loading) return <LoadingSpinner text="Checking gateway status..." />;
  if (error) return <ErrorState message={error} onRetry={fetchData} />;

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>Gateway Overview</h2>
          <p className="page-subtitle">
            Real-time status, health probes, and inference performance
          </p>
        </div>
        <button className="btn btn-secondary btn-sm" onClick={fetchData}>
          Refresh
        </button>
      </div>

      <div className="overview-grid">
        {/* Liveness Card */}
        <div className={`metric-card ${live?.status === 'ok' ? 'status-ok' : 'status-danger'}`}>
          <div className="card-header">
            <span className="card-title">Liveness Probe</span>
            <span className="status-dot" />
          </div>
          <div className="card-value">{live?.status === 'ok' ? 'Online' : 'Offline'}</div>
          <p className="card-detail">
            <code>GET /health/live</code>
          </p>
        </div>

        {/* Readiness Card */}
        <div className={`metric-card ${ready?.status === 'ok' ? 'status-ok' : 'status-warning'}`}>
          <div className="card-header">
            <span className="card-title">Readiness Probe</span>
            <span className="status-dot" />
          </div>
          <div className="card-value">{ready?.status === 'ok' ? 'Ready' : 'Degraded'}</div>
          <p className="card-detail">
            {ready?.config_stale ? '⚠️ Snapshot Stale' : 'Snapshot loaded'}
            {ready?.snapshot_age_ms ? ` (${Math.round(ready.snapshot_age_ms / 1000)}s ago)` : ''}
          </p>
        </div>

        {/* Error Rate Card */}
        <div className="metric-card">
          <div className="card-header">
            <span className="card-title">Error Rate</span>
          </div>
          <div className="card-value">
            {summary ? `${(summary.errorRate * 100).toFixed(1)}%` : '0.0%'}
          </div>
          <p className="card-detail">
            {summary?.errorRequests ?? 0} errors / {summary?.totalRequests ?? 0} requests
          </p>
        </div>

        {/* Total Requests Card */}
        <div className="metric-card">
          <div className="card-header">
            <span className="card-title">Total Requests</span>
          </div>
          <div className="card-value">{(summary?.totalRequests ?? 0).toLocaleString()}</div>
          <p className="card-detail">All-time tracked events</p>
        </div>
      </div>

      {/* Latency & Throughput Row */}
      <div className="section-card">
        <h3>Latency Distribution</h3>
        <p className="section-subtitle">Gateway server round-trip latency percentiles</p>

        <div className="latency-grid">
          <div className="latency-box">
            <span className="latency-label">p50 Median</span>
            <span className="latency-val">{summary?.p50LatencyMs ?? 0} ms</span>
          </div>
          <div className="latency-box">
            <span className="latency-label">p90 Latency</span>
            <span className="latency-val">{summary?.p90LatencyMs ?? 0} ms</span>
          </div>
          <div className="latency-box">
            <span className="latency-label">p95 Latency</span>
            <span className="latency-val">{summary?.p95LatencyMs ?? 0} ms</span>
          </div>
        </div>
      </div>

      {/* Token Usage Row */}
      <div className="section-card">
        <h3>Tokens Processed</h3>
        <div className="tokens-grid">
          <div className="token-box">
            <span className="token-label">Tokens In (Prompt)</span>
            <span className="token-val">{(summary?.totalTokensIn ?? 0).toLocaleString()}</span>
          </div>
          <div className="token-box">
            <span className="token-label">Tokens Out (Completion)</span>
            <span className="token-val">{(summary?.totalTokensOut ?? 0).toLocaleString()}</span>
          </div>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="quick-actions">
        <button className="btn btn-secondary" onClick={() => onNavigate('providers')}>
          Configure Providers →
        </button>
        <button className="btn btn-secondary" onClick={() => onNavigate('combos')}>
          Manage Combos →
        </button>
        <button className="btn btn-secondary" onClick={() => onNavigate('keys')}>
          Generate Gateway Keys →
        </button>
        <button className="btn btn-secondary" onClick={() => onNavigate('usage')}>
          Inspect Usage Logs →
        </button>
      </div>
    </div>
  );
}
