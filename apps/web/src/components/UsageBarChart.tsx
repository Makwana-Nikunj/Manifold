import React, { useState, useMemo } from 'react';
import type { UsageTimeseriesBucket, UsageTimeseriesResponse } from '../types.js';

interface UsageBarChartProps {
  data: UsageTimeseriesResponse | null;
  loading: boolean;
  granularity: 'day' | 'week' | 'month';
  onGranularityChange: (g: 'day' | 'week' | 'month') => void;
  selectedDate?: string | null;
  onSelectDate?: (date: string | null) => void;
}

type MetricView = 'tokens' | 'requests' | 'combined';

export function UsageBarChart({
  data,
  loading,
  granularity,
  onGranularityChange,
  selectedDate,
  onSelectDate,
}: UsageBarChartProps) {
  const [metricView, setMetricView] = useState<MetricView>('tokens');
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [lockedIndex, setLockedIndex] = useState<number | null>(null);

  const buckets = data?.buckets || [];

  // Compute period aggregates
  const stats = useMemo(() => {
    let totalTokens = 0;
    let totalTokensIn = 0;
    let totalTokensOut = 0;
    let totalRequests = 0;
    const modelTotals: Record<string, { model: string; provider: string; tokens: number; requests: number }> = {};

    for (const b of buckets) {
      totalTokens += b.totalTokens;
      totalTokensIn += b.tokensIn;
      totalTokensOut += b.tokensOut;
      totalRequests += b.totalRequests;

      for (const m of b.models) {
        const key = `${m.provider}/${m.model}`;
        if (!modelTotals[key]) {
          modelTotals[key] = { model: m.model, provider: m.provider, tokens: 0, requests: 0 };
        }
        modelTotals[key].tokens += m.tokens;
        modelTotals[key].requests += m.requests;
      }
    }

    const sortedModels = Object.values(modelTotals).sort((a, b) => b.tokens - a.tokens);
    const topModel = sortedModels[0] || null;
    const avgTokensPerReq = totalRequests > 0 ? Math.round(totalTokens / totalRequests) : 0;

    return {
      totalTokens,
      totalTokensIn,
      totalTokensOut,
      totalRequests,
      avgTokensPerReq,
      topModel,
      activeModelsCount: sortedModels.length,
    };
  }, [buckets]);

  // Max values for proportional scaling
  const maxTokens = useMemo(() => {
    return Math.max(...buckets.map((b) => b.totalTokens), 10);
  }, [buckets]);

  const maxRequests = useMemo(() => {
    return Math.max(...buckets.map((b) => b.totalRequests), 5);
  }, [buckets]);

  // Format date helper based on granularity
  const formatPeriodLabel = (isoDate: string, g: 'day' | 'week' | 'month', full = false) => {
    try {
      const d = new Date(isoDate);
      if (isNaN(d.getTime())) return isoDate;

      if (g === 'month') {
        return d.toLocaleDateString(undefined, full ? { month: 'long', year: 'numeric' } : { month: 'short', year: '2-digit' });
      }
      if (g === 'week') {
        const end = new Date(d);
        end.setDate(d.getDate() + 6);
        if (full) {
          return `Week of ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
        }
        return `Wk ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
      }
      // Day
      if (full) {
        return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
      }
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch {
      return isoDate;
    }
  };

  const activeIndex = lockedIndex !== null ? lockedIndex : hoveredIndex;
  const activeBucket = activeIndex !== null && buckets[activeIndex] ? buckets[activeIndex] : null;

  return (
    <div className="usage-analytics-card">
      {/* Chart Header with Controls */}
      <div className="usage-chart-header">
        <div>
          <div className="usage-chart-title-row">
            <span className="usage-chart-icon">📊</span>
            <h3 className="usage-chart-title">Token & Request Analytics</h3>
            <span className="badge badge-primary-subtle" style={{ marginLeft: '0.5rem' }}>
              {granularity === 'day' ? 'Daily' : granularity === 'week' ? 'Weekly' : 'Monthly'}
            </span>
          </div>
          <p className="meta-text" style={{ marginTop: '0.2rem' }}>
            Day-wise traffic volume, prompt vs completion token trends, and model distribution
          </p>
        </div>

        <div className="usage-chart-controls">
          {/* Metric View Toggle */}
          <div className="btn-group btn-group-sm">
            <button
              className={`btn ${metricView === 'tokens' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setMetricView('tokens')}
              title="View Token Volume"
            >
              Tokens
            </button>
            <button
              className={`btn ${metricView === 'requests' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setMetricView('requests')}
              title="View Request Counts"
            >
              Requests
            </button>
            <button
              className={`btn ${metricView === 'combined' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setMetricView('combined')}
              title="View Both Metrics"
            >
              Both
            </button>
          </div>

          {/* Granularity Toggle */}
          <div className="granularity-toggle">
            <button
              className={`granularity-btn ${granularity === 'day' ? 'active' : ''}`}
              onClick={() => onGranularityChange('day')}
            >
              Daily
            </button>
            <button
              className={`granularity-btn ${granularity === 'week' ? 'active' : ''}`}
              onClick={() => onGranularityChange('week')}
            >
              Weekly
            </button>
            <button
              className={`granularity-btn ${granularity === 'month' ? 'active' : ''}`}
              onClick={() => onGranularityChange('month')}
            >
              Monthly
            </button>
          </div>
        </div>
      </div>

      {/* Analytics Mini Summary Row */}
      <div className="usage-chart-metrics-row">
        <div className="metric-chip">
          <span className="metric-chip-label">Total Tokens in View</span>
          <span className="metric-chip-value" style={{ color: 'var(--color-primary-light, #818cf8)' }}>
            {stats.totalTokens.toLocaleString()}
          </span>
          <span className="metric-chip-sub">
            {stats.totalTokensIn.toLocaleString()} in · {stats.totalTokensOut.toLocaleString()} out
          </span>
        </div>

        <div className="metric-chip">
          <span className="metric-chip-label">Total Requests</span>
          <span className="metric-chip-value" style={{ color: '#06b6d4' }}>
            {stats.totalRequests.toLocaleString()}
          </span>
          <span className="metric-chip-sub">
            across {buckets.length} {granularity === 'day' ? 'days' : granularity === 'week' ? 'weeks' : 'months'}
          </span>
        </div>

        <div className="metric-chip">
          <span className="metric-chip-label">Avg Tokens / Request</span>
          <span className="metric-chip-value" style={{ color: '#10b981' }}>
            {stats.avgTokensPerReq.toLocaleString()}
          </span>
          <span className="metric-chip-sub">tokens per call</span>
        </div>

        {stats.topModel && (
          <div className="metric-chip">
            <span className="metric-chip-label">Top Consuming Model</span>
            <span className="metric-chip-value" style={{ fontSize: '0.95rem', color: '#f59e0b', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }} title={stats.topModel.model}>
              {stats.topModel.model.split('/').pop() || stats.topModel.model}
            </span>
            <span className="metric-chip-sub">
              {stats.topModel.tokens.toLocaleString()} tok ({stats.topModel.provider})
            </span>
          </div>
        )}
      </div>

      {/* Main Chart Body */}
      {loading ? (
        <div className="chart-loading-box">
          <span className="spinner spinner-sm" style={{ marginRight: '0.5rem' }} />
          <span>Loading usage timeseries...</span>
        </div>
      ) : buckets.length === 0 ? (
        <div className="chart-empty-box">
          <p>No usage events recorded for the selected filter parameters.</p>
        </div>
      ) : (
        <div className="chart-viewport-wrapper">
          <div className="chart-bars-container">
            {/* Background gridlines */}
            <div className="chart-gridlines">
              <div className="gridline"><span className="gridline-val">{metricView === 'requests' ? maxRequests : maxTokens.toLocaleString()}</span></div>
              <div className="gridline"><span className="gridline-val">{metricView === 'requests' ? Math.round(maxRequests * 0.66) : Math.round(maxTokens * 0.66).toLocaleString()}</span></div>
              <div className="gridline"><span className="gridline-val">{metricView === 'requests' ? Math.round(maxRequests * 0.33) : Math.round(maxTokens * 0.33).toLocaleString()}</span></div>
              <div className="gridline baseline"><span className="gridline-val">0</span></div>
            </div>

            {/* Bars */}
            <div className="chart-columns-flex">
              {buckets.map((b, idx) => {
                const tokenHeightPct = maxTokens > 0 ? Math.max(Math.round((b.totalTokens / maxTokens) * 100), b.totalTokens > 0 ? 5 : 2) : 2;
                const reqHeightPct = maxRequests > 0 ? Math.max(Math.round((b.totalRequests / maxRequests) * 100), b.totalRequests > 0 ? 5 : 2) : 2;
                const isHovered = activeIndex === idx;
                const isSelected = selectedDate === b.period;

                return (
                  <div
                    key={b.period}
                    className={`chart-bar-slot ${isHovered ? 'bar-hovered' : ''} ${isSelected ? 'bar-selected' : ''}`}
                    onMouseEnter={() => setHoveredIndex(idx)}
                    onMouseLeave={() => setHoveredIndex(null)}
                    onClick={() => {
                      if (lockedIndex === idx) {
                        setLockedIndex(null);
                        onSelectDate?.(null);
                      } else {
                        setLockedIndex(idx);
                        onSelectDate?.(b.period);
                      }
                    }}
                  >
                    {/* Floating top label */}
                    <div className="bar-top-value">
                      {metricView === 'tokens'
                        ? b.totalTokens > 999
                          ? `${(b.totalTokens / 1000).toFixed(1)}k`
                          : b.totalTokens
                        : metricView === 'requests'
                          ? b.totalRequests
                          : `${b.totalTokens > 999 ? (b.totalTokens / 1000).toFixed(0) + 'k' : b.totalTokens} / ${b.totalRequests}`}
                    </div>

                    {/* Bar visualization */}
                    <div className="bar-track">
                      {metricView === 'tokens' ? (
                        <div
                          className="bar-fill bar-fill-tokens"
                          style={{ height: `${tokenHeightPct}%` }}
                        >
                          <div className="bar-glow" />
                        </div>
                      ) : metricView === 'requests' ? (
                        <div
                          className="bar-fill bar-fill-requests"
                          style={{ height: `${reqHeightPct}%` }}
                        >
                          <div className="bar-glow" />
                        </div>
                      ) : (
                        <div className="bar-dual-wrapper">
                          <div
                            className="bar-fill bar-fill-tokens bar-dual-item"
                            style={{ height: `${tokenHeightPct}%` }}
                            title={`${b.totalTokens.toLocaleString()} tokens`}
                          />
                          <div
                            className="bar-fill bar-fill-requests bar-dual-item"
                            style={{ height: `${reqHeightPct}%` }}
                            title={`${b.totalRequests.toLocaleString()} requests`}
                          />
                        </div>
                      )}
                    </div>

                    {/* Date label at bottom */}
                    <div className="bar-x-label" title={formatPeriodLabel(b.period, granularity, true)}>
                      {formatPeriodLabel(b.period, granularity)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Interactive Popover Tooltip for Active / Hovered Bar */}
          {activeBucket && (
            <div className="chart-hover-popover">
              <div className="popover-header">
                <div className="popover-date-badge">
                  <span>📅</span>
                  <strong>{formatPeriodLabel(activeBucket.period, granularity, true)}</strong>
                </div>
                {lockedIndex !== null && (
                  <button
                    className="btn btn-ghost btn-xs"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLockedIndex(null);
                      onSelectDate?.(null);
                    }}
                    title="Unlock tooltip"
                  >
                    ✕ Unlock
                  </button>
                )}
              </div>

              {/* Top Key Metrics */}
              <div className="popover-metrics-grid">
                <div className="popover-metric-box">
                  <span className="popover-metric-label">Total Tokens</span>
                  <span className="popover-metric-val" style={{ color: 'var(--color-primary-light, #818cf8)' }}>
                    {activeBucket.totalTokens.toLocaleString()}
                  </span>
                  <span className="popover-metric-sub">
                    {activeBucket.tokensIn.toLocaleString()} in · {activeBucket.tokensOut.toLocaleString()} out
                  </span>
                </div>

                <div className="popover-metric-box">
                  <span className="popover-metric-label">Inference Requests</span>
                  <span className="popover-metric-val" style={{ color: '#06b6d4' }}>
                    {activeBucket.totalRequests.toLocaleString()}
                  </span>
                  <span className="popover-metric-sub">
                    {activeBucket.totalRequests > 0
                      ? `${Math.round(activeBucket.totalTokens / activeBucket.totalRequests).toLocaleString()} tok/req`
                      : '0 tok/req'}
                  </span>
                </div>
              </div>

              {/* Models Breakdown with Tokens Used */}
              <div className="popover-models-section">
                <div className="popover-models-title">
                  <span>Models Used in this Period ({activeBucket.models.length})</span>
                  <span className="meta-text" style={{ fontSize: '0.72rem' }}>Hover breakdown</span>
                </div>

                <div className="popover-models-list">
                  {activeBucket.models.map((m, mIdx) => {
                    const tokenSharePct =
                      activeBucket.totalTokens > 0
                        ? Math.round((m.tokens / activeBucket.totalTokens) * 100)
                        : 0;
                    const reqSharePct =
                      activeBucket.totalRequests > 0
                        ? Math.round((m.requests / activeBucket.totalRequests) * 100)
                        : 0;

                    return (
                      <div key={mIdx} className="popover-model-item">
                        <div className="popover-model-row-header">
                          <div className="popover-model-name-group">
                            <span className="badge badge-provider-subtle">{m.provider}</span>
                            <span className="popover-model-id" title={m.model}>
                              {m.model}
                            </span>
                          </div>
                          <div className="popover-model-token-val">
                            <strong>{m.tokens.toLocaleString()}</strong> tokens ({tokenSharePct}%)
                          </div>
                        </div>

                        {/* Progress Bar for Token Proportion */}
                        <div className="popover-progress-track">
                          <div
                            className="popover-progress-fill"
                            style={{
                              width: `${Math.max(tokenSharePct, 2)}%`,
                              background:
                                mIdx === 0
                                  ? 'linear-gradient(90deg, #6366f1, #818cf8)'
                                  : mIdx === 1
                                    ? 'linear-gradient(90deg, #06b6d4, #10b981)'
                                    : 'linear-gradient(90deg, #f59e0b, #fbbf24)',
                            }}
                          />
                        </div>

                        <div className="popover-model-details-row">
                          <span>
                            {m.requests} requests ({reqSharePct}%)
                          </span>
                          <span>
                            {m.tokensIn.toLocaleString()} in / {m.tokensOut.toLocaleString()} out
                          </span>
                          <span>
                            {m.requests > 0 ? Math.round(m.tokens / m.requests) : 0} avg tok/call
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="popover-hint">
                <span>💡 Click any bar to lock / pin this model breakdown view</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
