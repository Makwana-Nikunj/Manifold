import React, { useEffect, useState, useMemo } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import { UsageBarChart } from '../components/UsageBarChart.js';
import type { UsageEvent, UsageStep, UsageSummary, UsageTimeseriesResponse } from '../types.js';

export function UsagePage() {
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [timeseries, setTimeseries] = useState<UsageTimeseriesResponse | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingTimeseries, setLoadingTimeseries] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Granularity & Date Filter for Bar Chart
  const [granularity, setGranularity] = useState<'day' | 'week' | 'month'>('day');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  // Filters
  const [filterProvider, setFilterProvider] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');
  const [filterCombo, setFilterCombo] = useState<string>('');
  const [filterStrategy, setFilterStrategy] = useState<string>('');

  // Selected event for attempt trail & step drilldown modal
  const [selectedEvent, setSelectedEvent] = useState<UsageEvent | null>(null);
  const [eventSteps, setEventSteps] = useState<UsageStep[]>([]);
  const [loadingSteps, setLoadingSteps] = useState(false);

  // Refresh & Live feedback
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
  const [autoRefreshInterval, setAutoRefreshInterval] = useState<number>(0);

  const fetchTimeseriesData = async (g = granularity) => {
    setLoadingTimeseries(true);
    try {
      const trimmedCombo = filterCombo.trim();
      const res = await api.getUsageTimeseries({
        granularity: g,
        comboId: trimmedCombo || undefined,
        strategy: filterStrategy || undefined,
        provider: filterProvider || undefined,
      });
      setTimeseries(res);
    } catch {
      // Non-fatal timeseries error
    } finally {
      setLoadingTimeseries(false);
    }
  };

  const fetchEventsAndSummary = async (cursor?: string, append = false) => {
    if (append) {
      setLoadingMore(true);
    } else {
      setIsRefreshing(true);
      if (events.length === 0) setLoading(true);
    }
    setError(null);

    try {
      const trimmedCombo = filterCombo.trim();
      const [usageRes, summaryRes, timeseriesRes] = await Promise.all([
        api.getUsage({
          limit: 25,
          cursor,
          provider: filterProvider || undefined,
          status: filterStatus ? Number(filterStatus) : undefined,
          comboId: trimmedCombo || undefined,
          strategy: filterStrategy || undefined,
        }),
        !cursor
          ? api.getUsageSummary({
              comboId: trimmedCombo || undefined,
              strategy: filterStrategy || undefined,
            })
          : Promise.resolve(null),
        !cursor
          ? api.getUsageTimeseries({
              granularity,
              comboId: trimmedCombo || undefined,
              strategy: filterStrategy || undefined,
              provider: filterProvider || undefined,
            })
          : Promise.resolve(null),
      ]);

      if (append) {
        setEvents((prev) => [...prev, ...usageRes.items]);
      } else {
        setEvents(usageRes.items);
      }
      setNextCursor(usageRes.nextCursor);

      if (summaryRes) {
        setSummary(summaryRes);
      }
      if (timeseriesRes) {
        setTimeseries(timeseriesRes);
      }
      setLastUpdated(new Date());
    } catch (err: any) {
      setError(err.message || 'Failed to fetch usage logs');
    } finally {
      setLoading(false);
      setLoadingMore(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    void fetchEventsAndSummary();
  }, [filterProvider, filterStatus, filterCombo, filterStrategy]);

  // Handle granularity change
  const handleGranularityChange = (g: 'day' | 'week' | 'month') => {
    setGranularity(g);
    setSelectedDate(null);
    void fetchTimeseriesData(g);
  };

  // Auto-refresh timer
  useEffect(() => {
    if (autoRefreshInterval <= 0) return;
    const timer = setInterval(() => {
      void fetchEventsAndSummary();
    }, autoRefreshInterval);
    return () => clearInterval(timer);
  }, [autoRefreshInterval, filterProvider, filterStatus, filterCombo, filterStrategy, granularity]);

  const handleLoadMore = () => {
    if (nextCursor) {
      void fetchEventsAndSummary(nextCursor, true);
    }
  };

  const handleOpenTrail = async (ev: UsageEvent) => {
    setSelectedEvent(ev);
    setEventSteps([]);
    setLoadingSteps(true);
    try {
      const res = await api.getUsageSteps(ev.id);
      setEventSteps(res.steps || []);
    } catch {
      setEventSteps([]);
    } finally {
      setLoadingSteps(false);
    }
  };

  // Filter events by selected date from bar chart if active
  const filteredEvents = useMemo(() => {
    if (!selectedDate) return events;
    return events.filter((ev) => {
      const evDate = new Date(ev.ts);
      const targetDate = new Date(selectedDate);
      if (granularity === 'month') {
        return (
          evDate.getFullYear() === targetDate.getFullYear() &&
          evDate.getMonth() === targetDate.getMonth()
        );
      }
      if (granularity === 'week') {
        const diffDays = Math.floor(
          (evDate.getTime() - targetDate.getTime()) / (1000 * 60 * 60 * 24),
        );
        return diffDays >= 0 && diffDays < 7;
      }
      return evDate.toDateString() === targetDate.toDateString();
    });
  }, [events, selectedDate, granularity]);

  if (loading && events.length === 0) return <LoadingSpinner text="Loading usage logs..." />;
  if (error && events.length === 0)
    return <ErrorState message={error} onRetry={() => fetchEventsAndSummary()} />;

  const avgTokensPerRequest =
    summary && summary.totalRequests > 0
      ? Math.round((summary.totalTokensIn + summary.totalTokensOut) / summary.totalRequests)
      : 0;

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>Usage & Inference Events</h2>
          <p className="page-subtitle">
            Keyset-paginated inference requests, latency logs, token tracking, and granular step drill-downs
          </p>
        </div>

        {/* Filters & Actions */}
        <div className="filters-row" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
          <input
            type="text"
            className="form-control form-control-sm"
            placeholder="Filter Combo ID..."
            value={filterCombo}
            onChange={(e) => setFilterCombo(e.target.value)}
            style={{ minWidth: '140px' }}
          />

          <select
            className="form-control form-control-sm"
            value={filterStrategy}
            onChange={(e) => setFilterStrategy(e.target.value)}
          >
            <option value="">All Strategies</option>
            <option value="fallback">Fallback (Priority)</option>
            <option value="round_robin">Round Robin</option>
            <option value="weighted">Weighted</option>
            <option value="least_in_flight">Least In Flight</option>
            <option value="p2c">Power-of-2-Choices</option>
            <option value="last_known_good">Last Known Good</option>
            <option value="cost_optimized">Cost Optimized</option>
            <option value="context_optimized">Context Optimized</option>
            <option value="smart">Smart Rules</option>
          </select>

          <select
            className="form-control form-control-sm"
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
          >
            <option value="">All Statuses</option>
            <option value="200">200 OK</option>
            <option value="400">400 Bad Request</option>
            <option value="429">429 Rate / Budget</option>
            <option value="502">502 Upstream Failed</option>
            <option value="504">504 Deadline Exceeded</option>
          </select>

          <select
            className="form-control form-control-sm"
            value={autoRefreshInterval}
            onChange={(e) => setAutoRefreshInterval(Number(e.target.value))}
            title="Auto-refresh interval"
            style={{ width: 'auto' }}
          >
            <option value={0}>Auto: Off</option>
            <option value={5000}>Auto: 5s</option>
            <option value={10000}>Auto: 10s</option>
            <option value={30000}>Auto: 30s</option>
          </select>

          <button
            className="btn btn-secondary btn-sm"
            onClick={() => void fetchEventsAndSummary()}
            disabled={isRefreshing}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', minWidth: '95px', justifyContent: 'center' }}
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

          {lastUpdated && (
            <span
              className="meta-text"
              style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginLeft: '0.25rem' }}
              title="Last time usage logs were fetched"
            >
              Updated: {lastUpdated.toLocaleTimeString()}
            </span>
          )}
        </div>
      </div>

      {/* Visible Error Notification Banner */}
      {error && (
        <div
          style={{
            backgroundColor: 'rgba(239, 68, 68, 0.15)',
            border: '1px solid var(--color-danger, #ef4444)',
            borderRadius: 'var(--radius-sm, 6px)',
            padding: '0.75rem 1rem',
            marginBottom: '1rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            color: '#fca5a5',
          }}
        >
          <span>⚠️ <strong>Error loading usage logs:</strong> {error}</span>
          <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>✕</button>
        </div>
      )}

      {/* Usage & Cost Summary Cards (§6.5, §6.12, Task 11.7) */}
      {summary && (
        <div
          className="summary-cards-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: '1rem',
            marginBottom: '1.5rem',
          }}
        >
          <div className="card" style={{ padding: '1rem' }}>
            <div className="meta-text">Total Requests</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>{summary.totalRequests.toLocaleString()}</div>
            <div className="meta-text">{summary.successfulRequests.toLocaleString()} success / {summary.errorRequests.toLocaleString()} errors</div>
          </div>

          <div className="card" style={{ padding: '1rem' }}>
            <div className="meta-text">Total Tokens</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold', color: 'var(--color-primary-light, #818cf8)' }}>
              {(summary.totalTokensIn + summary.totalTokensOut).toLocaleString()}
            </div>
            <div className="meta-text">
              {summary.totalTokensIn.toLocaleString()} in / {summary.totalTokensOut.toLocaleString()} out
            </div>
          </div>

          <div className="card" style={{ padding: '1rem' }}>
            <div className="meta-text">Avg Tokens / Request</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold', color: '#10b981' }}>
              {avgTokensPerRequest.toLocaleString()}
            </div>
            <div className="meta-text">Tokens per inference call</div>
          </div>

          <div className="card" style={{ padding: '1rem' }}>
            <div className="meta-text">Total Known Spend</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold', color: 'var(--color-primary, #6366f1)' }}>
              ${summary.totalCost.toFixed(4)} {summary.costCurrency || 'USD'}
            </div>
            <div className="meta-text">Committed charges</div>
          </div>

          <div className="card" style={{ padding: '1rem' }}>
            <div className="meta-text">Always-Visible Unknown Cost</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold', color: summary.unknownCostCalls > 0 ? '#f59e0b' : '#10b981' }}>
              {summary.unknownCostCalls.toLocaleString()} calls
            </div>
            <div className="meta-text">Excluded from currency totals (§6.5)</div>
          </div>
        </div>
      )}

      {/* Interactive Day/Week/Month Token & Request Bar Chart with Model Hover Popover */}
      <UsageBarChart
        data={timeseries}
        loading={loadingTimeseries}
        granularity={granularity}
        onGranularityChange={handleGranularityChange}
        selectedDate={selectedDate}
        onSelectDate={setSelectedDate}
      />

      {/* Inference Events Table */}
      {events.length === 0 ? (
        <EmptyState
          title="No usage recorded yet"
          message="Once clients begin making requests through /v1/chat/completions, events will appear here."
        />
      ) : (
        <div className="table-card">
          <div className="table-card-header">
            <div className="table-card-title-group">
              <span style={{ fontSize: '1.1rem' }}>⚡</span>
              <h4 className="table-card-title">Inference Activity Log</h4>
              <span className="badge badge-secondary" style={{ fontSize: '0.72rem' }}>
                {filteredEvents.length} {filteredEvents.length === 1 ? 'event' : 'events'}
              </span>
              {selectedDate && (
                <span className="badge badge-primary-subtle" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <span>Filtered: {new Date(selectedDate).toLocaleDateString()}</span>
                  <button
                    onClick={() => setSelectedDate(null)}
                    style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', padding: '0 2px' }}
                    title="Clear date filter"
                  >
                    ✕
                  </button>
                </span>
              )}
            </div>

            <span className="meta-text" style={{ fontSize: '0.75rem' }}>
              Showing {filteredEvents.length} of {summary?.totalRequests.toLocaleString() ?? events.length} requests
            </span>
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: '130px' }}>Time</th>
                <th>Requested</th>
                <th>Served By</th>
                <th style={{ width: '100px' }}>Status</th>
                <th style={{ width: '120px' }}>Latency</th>
                <th style={{ width: '150px' }}>Tokens / Req</th>
                <th style={{ width: '110px' }}>Cost</th>
                <th style={{ width: '100px' }}>Attempts</th>
                <th style={{ width: '90px', textAlign: 'right' }}>Details</th>
              </tr>
            </thead>
            <tbody>
              {filteredEvents.map((ev) => {
                const totalTokens = (ev.tokensIn ?? 0) + (ev.tokensOut ?? 0);
                const hasTokens = ev.tokensIn !== null || ev.tokensOut !== null;

                return (
                  <tr key={ev.id}>
                    <td>
                      <span className="timestamp-text" style={{ fontWeight: 600 }}>
                        {new Date(ev.ts).toLocaleTimeString()}
                      </span>
                      <div className="meta-text">{new Date(ev.ts).toLocaleDateString()}</div>
                    </td>

                    <td>
                      <div className="combo-pill">
                        <code>{ev.requested}</code>
                      </div>
                      {ev.strategy && (
                        <div style={{ marginTop: '2px' }}>
                          <span className="badge badge-secondary" style={{ fontSize: '0.68rem', padding: '1px 5px' }}>
                            {ev.strategy}
                          </span>
                        </div>
                      )}
                    </td>

                    <td>
                      <div style={{ marginBottom: '2px' }}>
                        <span className="badge badge-provider-subtle">{ev.selectedProvider}</span>
                      </div>
                      <span className="model-name-pill" title={ev.selectedModel}>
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

                    <td>
                      <div className="latency-cell">
                        <span className="latency-val">{ev.latencyMs.toLocaleString()} ms</span>
                        {ev.ttftMs && <span className="meta-text" style={{ fontSize: '0.7rem' }}>TTFT: {ev.ttftMs}ms</span>}
                        <div className="latency-micro-bar">
                          <div
                            className="latency-micro-fill"
                            style={{
                              width: `${Math.min(100, Math.max(10, (ev.latencyMs / 3000) * 100))}%`,
                              background: ev.latencyMs < 1000 ? '#10b981' : ev.latencyMs < 2500 ? '#f59e0b' : '#ef4444',
                            }}
                          />
                        </div>
                      </div>
                    </td>

                    {/* Tokens per Request (Empty Column Fixed) */}
                    <td>
                      {hasTokens ? (
                        <div
                          className="tokens-badge-cell"
                          title={`Total: ${totalTokens.toLocaleString()} tokens (${(ev.tokensIn ?? 0).toLocaleString()} in / ${(ev.tokensOut ?? 0).toLocaleString()} out)`}
                        >
                          <span className="tokens-total-val">
                            {totalTokens.toLocaleString()}{' '}
                            <span style={{ fontSize: '0.72rem', fontWeight: 500, color: 'var(--color-text-muted)' }}>
                              tok
                            </span>
                          </span>
                          <span className="tokens-split-val">
                            {(ev.tokensIn ?? 0).toLocaleString()} in · {(ev.tokensOut ?? 0).toLocaleString()} out
                          </span>
                        </div>
                      ) : (
                        <div className="tokens-badge-cell" title="0 tokens reported">
                          <span className="tokens-total-val" style={{ color: 'var(--color-text-muted)' }}>0 tok</span>
                          <span className="tokens-split-val">0 in · 0 out</span>
                        </div>
                      )}
                    </td>

                    <td>
                      {ev.costAmount != null ? (
                        <div>
                          <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}>
                            ${ev.costAmount.toFixed(4)}
                          </strong>
                          {ev.costBasis === 'estimate' && (
                            <span
                              className="badge badge-warning"
                              style={{ marginLeft: '4px', fontSize: '0.68rem', padding: '1px 4px' }}
                            >
                              est
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="badge badge-secondary" style={{ fontSize: '0.7rem', padding: '1px 5px' }}>
                          unknown
                        </span>
                      )}
                    </td>

                    <td>
                      <span className="badge badge-attempts" style={{ fontSize: '0.72rem' }}>
                        {ev.attempts?.length || ev.fallbackCount + 1} try
                        {ev.fallbackCount > 0 ? ` (${ev.fallbackCount} fallback)` : ''}
                      </span>
                    </td>

                    <td style={{ textAlign: 'right' }}>
                      <button className="btn btn-ghost btn-xs" onClick={() => handleOpenTrail(ev)}>
                        Drill-down →
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {nextCursor && (
            <div className="pagination-footer">
              <button
                className="btn btn-secondary btn-block"
                onClick={handleLoadMore}
                disabled={loadingMore}
              >
                {loadingMore ? 'Loading More...' : 'Load More Events'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Attempt Trail & Step Drill-down Modal (§6.12, Task 11.7) */}
      {selectedEvent && (
        <Modal
          title={`Inference Request Trace: ${selectedEvent.requestId}`}
          onClose={() => setSelectedEvent(null)}
        >
          <div className="trail-modal">
            <div className="trail-summary">
              <div>
                Requested: <code>{selectedEvent.requested}</code>
              </div>
              <div>
                Served by: <strong>{selectedEvent.selectedProvider}</strong> ({selectedEvent.selectedModel})
              </div>
              <div>
                Overall Status: <strong>{selectedEvent.status}</strong> ({selectedEvent.latencyMs} ms)
              </div>
              <div>
                Cost: <strong>{selectedEvent.costAmount != null ? `$${selectedEvent.costAmount.toFixed(4)} (${selectedEvent.costBasis})` : 'unknown'}</strong>
              </div>
            </div>

            {/* Granular Usage Steps (Task 11.6 & Task 11.7) */}
            <h4>Granular Execution Steps</h4>
            {loadingSteps ? (
              <p className="meta-text">Loading step details...</p>
            ) : eventSteps.length > 0 ? (
              <table className="data-table" style={{ marginBottom: '1.5rem' }}>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Role</th>
                    <th>Target</th>
                    <th>Status</th>
                    <th>Latency</th>
                    <th>Tokens</th>
                    <th>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {eventSteps.map((step) => (
                    <tr key={step.id}>
                      <td>{step.stepIndex}</td>
                      <td><code>{step.role}</code></td>
                      <td>{step.provider}/{step.modelId}</td>
                      <td>
                        <span className={`status-pill ${step.status < 300 ? 'status-healthy' : 'status-danger'}`}>
                          {step.status}
                        </span>
                      </td>
                      <td>{step.latencyMs}ms</td>
                      <td>{step.tokensIn ?? 0} / {step.tokensOut ?? 0}</td>
                      <td>{step.costAmount != null ? `$${step.costAmount.toFixed(4)}` : 'unknown'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="meta-text" style={{ marginBottom: '1rem' }}>No individual step records logged.</p>
            )}

            <h4>Attempts Chronology</h4>
            {selectedEvent.attempts && selectedEvent.attempts.length > 0 ? (
              <div className="attempts-timeline">
                {selectedEvent.attempts.map((att, idx) => (
                  <div
                    key={idx}
                    className={`attempt-item ${att.status >= 200 && att.status < 300 ? 'attempt-success' : 'attempt-failed'}`}
                  >
                    <div className="attempt-badge">Attempt #{idx + 1}</div>
                    <div className="attempt-details">
                      <strong>{att.provider}</strong> / {att.model}
                      <div>
                        Status: <strong>{att.status}</strong> ({att.latencyMs}ms)
                      </div>
                      {att.error && <div className="attempt-error text-danger">{att.error}</div>}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="meta-text">No detailed candidate trace logged for this request.</p>
            )}

            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setSelectedEvent(null)}>
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
