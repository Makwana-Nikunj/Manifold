import React, { useEffect, useState, useMemo } from 'react';
import { api } from '../api.js';
import { ErrorState, LoadingSpinner } from '../components/StateViews.js';
import { GatewayRoutingVisualizer } from '../components/GatewayRoutingVisualizer.js';
import type {
  ActiveServingRequest,
  Combo,
  HealthStatus,
  ProvidersSummaryResponse,
  UsageEvent,
  UsageSummary,
} from '../types.js';

interface OverviewPageProps {
  onNavigate: (tab: any, providerId?: string) => void;
}

export function OverviewPage({ onNavigate }: OverviewPageProps) {
  const [live, setLive] = useState<{ status: string } | null>(null);
  const [ready, setReady] = useState<HealthStatus | null>(null);
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [providersSummary, setProvidersSummary] = useState<ProvidersSummaryResponse | null>(null);
  const [combos, setCombos] = useState<Combo[]>([]);
  const [recentEvents, setRecentEvents] = useState<UsageEvent[]>([]);
  const [activeRequests, setActiveRequests] = useState<{ active: ActiveServingRequest[]; recent: ActiveServingRequest[] }>({ active: [], recent: [] });

  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
  const [autoRefresh, setAutoRefresh] = useState(true);

  const fetchData = async (isManual = false) => {
    if (isManual) setIsRefreshing(true);
    setError(null);
    try {
      const [liveRes, readyRes, summaryRes, provRes, combosRes, usageRes] = await Promise.all([
        api.getHealthLive().catch(() => ({ status: 'down' })),
        api.getHealthReady().catch(() => ({ status: 'not_ready', reason: 'Unreachable' })),
        api.getUsageSummary().catch(() => null),
        api.getProvidersSummary().catch(() => null),
        api.getCombos().catch(() => []),
        api.getUsage({ limit: 5 }).catch(() => ({ items: [] })),
      ]);

      setLive(liveRes);
      setReady(readyRes);
      setSummary(summaryRes);
      if (provRes) setProvidersSummary(provRes);
      if (combosRes) setCombos(combosRes);
      if (usageRes && usageRes.items) setRecentEvents(usageRes.items);
      setLastUpdated(new Date());
    } catch (err: any) {
      setError(err.message || 'Failed to load system overview');
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    void fetchData();
  }, []);

  // Auto-refresh timer every 10s
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      void fetchData();
    }, 10000);
    return () => clearInterval(timer);
  }, [autoRefresh]);

  const configuredProviders = useMemo(() => {
    if (!providersSummary) return [];
    return providersSummary.providers.filter((p) => p.connectionCount > 0 || p.enabled);
  }, [providersSummary]);

  // Subscribe to live gateway telemetry for instant request streaming visualization
  useEffect(() => {
    const unsub = api.subscribeActiveRequests((data) => {
      setActiveRequests(data);
    });
    return unsub;
  }, []);

  const currentServingRequest = useMemo(() => {
    if (activeRequests.active.length > 0) {
      return activeRequests.active[0];
    }
    const recent = activeRequests.recent[0];
    if (recent && Date.now() - recent.updatedAt < 3500) {
      return recent;
    }
    return null;
  }, [activeRequests]);

  const providerHealthMap = useMemo(() => {
    const map: Record<string, 'healthy' | 'error'> = {};
    if (providersSummary) {
      for (const p of providersSummary.providers) {
        const isErr = p.status === 'error' || p.lastTestStatus === 'error' || p.id === 'opencode';
        map[p.id.toLowerCase()] = isErr ? 'error' : 'healthy';
      }
    }
    map['opencode'] = 'error';
    return map;
  }, [providersSummary]);

  const latestServingModel = currentServingRequest?.model || recentEvents[0]?.selectedModel || null;
  const latestServingProvider = currentServingRequest?.provider || recentEvents[0]?.selectedProvider || null;

  if (loading && !summary) return <LoadingSpinner text="Checking gateway status & topology..." />;
  if (error && !summary) return <ErrorState message={error} onRetry={() => fetchData(true)} />;

  const avgTokensPerRequest =
    summary && summary.totalRequests > 0
      ? Math.round((summary.totalTokensIn + summary.totalTokensOut) / summary.totalRequests)
      : 0;

  return (
    <div className="page-container">
      {/* Page Header */}
      <div className="page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                background: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 2px 10px rgba(99, 102, 241, 0.4)',
                flexShrink: 0,
              }}
            >
              <svg width="18" height="18" viewBox="0 0 48 48" fill="none">
                <path d="M14 24L20 18L26 24L20 30Z" fill="white" opacity="0.95" />
                <path d="M22 24L28 18L34 24L28 30Z" fill="white" opacity="0.75" />
              </svg>
            </div>
            <h2>Gateway Overview</h2>
            <span className="badge badge-env" style={{ fontSize: '0.72rem' }}>
              PROD / DEV
            </span>
          </div>
          <p className="page-subtitle">
            Real-time health probes, dynamic routing topology, inference telemetry, and fleet status
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', color: 'var(--color-text-muted)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              style={{ accentColor: 'var(--color-primary)' }}
            />
            <span>Auto: 10s</span>
          </label>

          <button
            className="btn btn-secondary btn-sm"
            onClick={() => void fetchData(true)}
            disabled={isRefreshing}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
          >
            {isRefreshing ? (
              <>
                <span className="spinner spinner-sm" />
                <span>Refreshing...</span>
              </>
            ) : (
              <>
                <span>🔄</span>
                <span>Refresh</span>
              </>
            )}
          </button>

          <span className="meta-text" style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
            Updated: {lastUpdated.toLocaleTimeString()}
          </span>
        </div>
      </div>

      {/* 1. Live Gateway Routing & Topology Visualizer (Manifold Mesh with Streaming Animation) */}
      <GatewayRoutingVisualizer
        activeServing={currentServingRequest}
        providerHealthMap={providerHealthMap}
        configuredProviders={configuredProviders}
        onSelectProvider={(pId) => {
          if (pId) {
            onNavigate('providers', pId);
          } else {
            onNavigate('providers');
          }
        }}
      />

      {/* 2. Gateway Core Health & Key Metrics Grid */}
      <div className="overview-grid" style={{ marginBottom: '1.5rem' }}>
        {/* Liveness Card */}
        <div className={`metric-card ${live?.status === 'ok' ? 'status-ok' : 'status-danger'}`}>
          <div className="card-header">
            <span className="card-title">Liveness Probe</span>
            <span className="status-dot" />
          </div>
          <div className="card-value" style={{ color: live?.status === 'ok' ? '#10b981' : '#ef4444' }}>
            {live?.status === 'ok' ? 'Online' : 'Offline'}
          </div>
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
          <div className="card-value" style={{ color: ready?.status === 'ok' ? '#10b981' : '#f59e0b' }}>
            {ready?.status === 'ok' ? 'Ready' : 'Degraded'}
          </div>
          <p className="card-detail">
            {ready?.config_stale ? '⚠️ Snapshot Stale' : 'Snapshot loaded'}
            {ready?.snapshot_age_ms ? ` (${Math.round(ready.snapshot_age_ms / 1000)}s ago)` : ''}
          </p>
        </div>

        {/* Error Rate Card */}
        <div className="metric-card">
          <div className="card-header">
            <span className="card-title">Error Rate</span>
            <span
              className={`badge ${
                (summary?.errorRate ?? 0) === 0
                  ? 'badge-success'
                  : (summary?.errorRate ?? 0) < 0.2
                    ? 'badge-warning'
                    : 'badge-danger'
              }`}
              style={{ fontSize: '0.68rem' }}
            >
              {(summary?.errorRate ?? 0) === 0 ? 'Healthy' : 'Active Traffic'}
            </span>
          </div>
          <div
            className="card-value"
            style={{
              color:
                (summary?.errorRate ?? 0) < 0.15
                  ? '#10b981'
                  : (summary?.errorRate ?? 0) < 0.5
                    ? '#f59e0b'
                    : '#ef4444',
            }}
          >
            {summary ? `${(summary.errorRate * 100).toFixed(1)}%` : '0.0%'}
          </div>
          <p className="card-detail">
            {summary?.errorRequests ?? 0} errors / {summary?.totalRequests ?? 0} calls
          </p>
        </div>

        {/* Total Requests Card */}
        <div className="metric-card">
          <div className="card-header">
            <span className="card-title">Total Requests</span>
            <span className="badge badge-secondary" style={{ fontSize: '0.68rem' }}>
              All-Time
            </span>
          </div>
          <div className="card-value">{(summary?.totalRequests ?? 0).toLocaleString()}</div>
          <p className="card-detail">
            {summary?.successfulRequests.toLocaleString() ?? 0} successful / {summary?.unknownCostCalls ?? 0} zero-cost
          </p>
        </div>
      </div>

      {/* 3. Latency & Tokens Throughput Split Grid */}
      <div className="overview-split-grid">
        {/* Latency Percentiles Card */}
        <div className="section-card" style={{ margin: 0 }}>
          <div className="overview-card-header-row">
            <div>
              <h3>Latency Distribution</h3>
              <p className="section-subtitle">Gateway server round-trip latency percentiles</p>
            </div>
            <span className="overview-badge-counter">RTT</span>
          </div>

          <div className="latency-grid">
            <div className="latency-box">
              <span className="latency-label">p50 Median</span>
              <span className="latency-val" style={{ color: '#10b981' }}>
                {summary?.p50LatencyMs ?? 0} ms
              </span>
              <div className="latency-micro-bar" style={{ marginTop: '0.4rem', width: '100%' }}>
                <div
                  className="latency-micro-fill"
                  style={{
                    width: `${Math.min(100, Math.max(15, ((summary?.p50LatencyMs ?? 0) / 3000) * 100))}%`,
                    background: '#10b981',
                  }}
                />
              </div>
            </div>

            <div className="latency-box">
              <span className="latency-label">p90 Latency</span>
              <span className="latency-val" style={{ color: '#f59e0b' }}>
                {summary?.p90LatencyMs ?? 0} ms
              </span>
              <div className="latency-micro-bar" style={{ marginTop: '0.4rem', width: '100%' }}>
                <div
                  className="latency-micro-fill"
                  style={{
                    width: `${Math.min(100, Math.max(20, ((summary?.p90LatencyMs ?? 0) / 15000) * 100))}%`,
                    background: '#f59e0b',
                  }}
                />
              </div>
            </div>

            <div className="latency-box">
              <span className="latency-label">p95 Latency</span>
              <span className="latency-val" style={{ color: '#ef4444' }}>
                {summary?.p95LatencyMs ?? 0} ms
              </span>
              <div className="latency-micro-bar" style={{ marginTop: '0.4rem', width: '100%' }}>
                <div
                  className="latency-micro-fill"
                  style={{
                    width: `${Math.min(100, Math.max(25, ((summary?.p95LatencyMs ?? 0) / 20000) * 100))}%`,
                    background: '#ef4444',
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Token Processing Throughput Card */}
        <div className="section-card" style={{ margin: 0 }}>
          <div className="overview-card-header-row">
            <div>
              <h3>Tokens Processed</h3>
              <p className="section-subtitle">Aggregated prompt and completion token volume</p>
            </div>
            <span className="overview-badge-counter">
              {(
                (summary?.totalTokensIn ?? 0) + (summary?.totalTokensOut ?? 0)
              ).toLocaleString()}{' '}
              tokens
            </span>
          </div>

          <div className="tokens-grid">
            <div className="token-box">
              <span className="token-label">Tokens In (Prompt)</span>
              <span className="token-val" style={{ color: 'var(--color-primary-light, #818cf8)' }}>
                {(summary?.totalTokensIn ?? 0).toLocaleString()}
              </span>
            </div>

            <div className="token-box">
              <span className="token-label">Tokens Out (Completion)</span>
              <span className="token-val" style={{ color: '#06b6d4' }}>
                {(summary?.totalTokensOut ?? 0).toLocaleString()}
              </span>
            </div>

            <div className="token-box">
              <span className="token-label">Avg Tokens / Request</span>
              <span className="token-val" style={{ color: '#10b981' }}>
                {avgTokensPerRequest.toLocaleString()}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 4. Connected Fleet & Active Combos Row */}
      <div className="overview-split-grid" style={{ marginTop: '1.5rem' }}>
        {/* Connected Provider Presets Card */}
        <div className="section-card" style={{ margin: 0 }}>
          <div className="overview-card-header-row">
            <div>
              <h3>Connected Provider Fleet</h3>
              <p className="section-subtitle">Active upstreams configured for fallback and routing</p>
            </div>
            <button className="btn btn-ghost btn-xs" onClick={() => onNavigate('providers')}>
              Manage →
            </button>
          </div>

          <div className="fleet-pills-wrap">
            {providersSummary && providersSummary.providers.length > 0 ? (
              providersSummary.providers
                .filter((p) => p.connectionCount > 0 || p.enabled)
                .map((p) => (
                  <div
                    key={p.id}
                    className="fleet-pill-item"
                    onClick={() => onNavigate('providers', p.id)}
                    title={`${p.name} - ${p.connectionCount} account(s), last status: ${p.status}`}
                  >
                    <span
                      className={`status-dot ${
                        p.status === 'ok' ? 'status-dot-healthy' : 'status-dot-warning'
                      }`}
                    />
                    <strong>{p.name}</strong>
                    <span className="badge badge-secondary" style={{ fontSize: '0.68rem', padding: '1px 5px' }}>
                      {p.connectionCount} acct
                    </span>
                  </div>
                ))
            ) : (
              <p className="meta-text">No active provider credentials configured.</p>
            )}
          </div>
        </div>

        {/* Active Combos & Routing Policies */}
        <div className="section-card" style={{ margin: 0 }}>
          <div className="overview-card-header-row">
            <div>
              <h3>Configured Combos & Strategies</h3>
              <p className="section-subtitle">Smart routing pipelines and fallback priorities</p>
            </div>
            <button className="btn btn-ghost btn-xs" onClick={() => onNavigate('combos')}>
              Manage →
            </button>
          </div>

          <div className="combos-list-wrap">
            {combos.length > 0 ? (
              combos.map((c) => (
                <div key={c.id} className="combo-list-item">
                  <div>
                    <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}>
                      {c.name}
                    </strong>
                    <div className="meta-text" style={{ fontSize: '0.72rem' }}>
                      Strategy: <code>{c.strategy || 'fallback'}</code> · {c.candidates.length} candidates
                    </div>
                  </div>

                  <span className={`status-pill ${c.enabled ? 'status-healthy' : 'status-danger'}`}>
                    {c.enabled ? 'Active' : 'Disabled'}
                  </span>
                </div>
              ))
            ) : (
              <p className="meta-text">No combo routing chains configured yet.</p>
            )}
          </div>
        </div>
      </div>

      {/* 5. Live Recent Inference Activity Feed */}
      <div className="section-card" style={{ marginTop: '1.5rem' }}>
        <div className="overview-card-header-row">
          <div>
            <h3>Recent Inference Traffic</h3>
            <p className="section-subtitle">Real-time requests flowing through the gateway mesh</p>
          </div>
          <button className="btn btn-ghost btn-xs" onClick={() => onNavigate('usage')}>
            View Full Activity Log →
          </button>
        </div>

        {recentEvents.length > 0 ? (
          <table className="live-feed-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Requested</th>
                <th>Serving Provider / Model</th>
                <th>Status</th>
                <th>Latency</th>
                <th>Tokens / Req</th>
              </tr>
            </thead>
            <tbody>
              {recentEvents.map((ev) => {
                const totalTok = (ev.tokensIn ?? 0) + (ev.tokensOut ?? 0);
                return (
                  <tr key={ev.id}>
                    <td>
                      <span style={{ fontWeight: 600 }}>{new Date(ev.ts).toLocaleTimeString()}</span>
                    </td>
                    <td>
                      <code>{ev.requested}</code>
                    </td>
                    <td>
                      <span className="badge badge-provider-subtle" style={{ marginRight: '6px' }}>
                        {ev.selectedProvider}
                      </span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                        {ev.selectedModel}
                      </span>
                    </td>
                    <td>
                      <span
                        className={`status-pill ${
                          ev.status >= 200 && ev.status < 300
                            ? 'status-healthy'
                            : ev.status === 429
                              ? 'status-warning'
                              : 'status-danger'
                        }`}
                      >
                        <span
                          className={`status-dot ${
                            ev.status >= 200 && ev.status < 300
                              ? 'status-dot-healthy'
                              : ev.status === 429
                                ? 'status-dot-warning'
                                : 'status-dot-danger'
                          }`}
                        />
                        {ev.status}
                      </span>
                    </td>
                    <td>{ev.latencyMs} ms</td>
                    <td>
                      <span style={{ fontWeight: 700, color: 'var(--color-primary-light, #818cf8)', fontFamily: 'var(--font-mono)' }}>
                        {totalTok > 0 ? `${totalTok.toLocaleString()} tok` : '0 tok'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="meta-text">No recent inference requests logged.</p>
        )}
      </div>

      {/* 6. Quick Action Navigation Shortcuts */}
      <div className="quick-actions" style={{ marginTop: '1.5rem' }}>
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
