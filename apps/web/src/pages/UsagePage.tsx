import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { UsageEvent, UsageStep, UsageSummary } from '../types.js';

export function UsagePage() {
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      const [usageRes, summaryRes] = await Promise.all([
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

  // Auto-refresh timer
  useEffect(() => {
    if (autoRefreshInterval <= 0) return;
    const timer = setInterval(() => {
      void fetchEventsAndSummary();
    }, autoRefreshInterval);
    return () => clearInterval(timer);
  }, [autoRefreshInterval, filterProvider, filterStatus, filterCombo, filterStrategy]);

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
      // Step drilldown is optional; attempt array remains available
      setEventSteps([]);
    } finally {
      setLoadingSteps(false);
    }
  };

  if (loading && events.length === 0) return <LoadingSpinner text="Loading usage logs..." />;
  if (error && events.length === 0)
    return <ErrorState message={error} onRetry={() => fetchEventsAndSummary()} />;

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>Usage & Inference Events</h2>
          <p className="page-subtitle">
            Keyset-paginated inference requests, latency logs, cost tracking, and granular step drill-downs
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
        <div className="summary-cards-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
          <div className="card" style={{ padding: '1rem' }}>
            <div className="meta-text">Total Requests</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>{summary.totalRequests.toLocaleString()}</div>
            <div className="meta-text">{summary.successfulRequests} success / {summary.errorRequests} errors</div>
          </div>

          <div className="card" style={{ padding: '1rem' }}>
            <div className="meta-text">Total Tokens</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>
              {(summary.totalTokensIn + summary.totalTokensOut).toLocaleString()}
            </div>
            <div className="meta-text">
              {summary.totalTokensIn.toLocaleString()} in / {summary.totalTokensOut.toLocaleString()} out
            </div>
          </div>

          <div className="card" style={{ padding: '1rem' }}>
            <div className="meta-text">Total Known Spend</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold', color: 'var(--color-primary, #6366f1)' }}>
              ${summary.totalCost.toFixed(4)} {summary.costCurrency || 'USD'}
            </div>
            <div className="meta-text">Actual & estimate committed charges</div>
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

      {events.length === 0 ? (
        <EmptyState
          title="No usage recorded yet"
          message="Once clients begin making requests through /v1/chat/completions, events will appear here."
        />
      ) : (
        <div className="table-card">
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Requested</th>
                <th>Served By</th>
                <th>Cost / Basis</th>
                <th>Status</th>
                <th>Latency</th>
                <th>Tokens</th>
                <th>Attempts</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => (
                <tr key={ev.id}>
                  <td>
                    <span className="timestamp-text">{new Date(ev.ts).toLocaleTimeString()}</span>
                    <div className="meta-text">{new Date(ev.ts).toLocaleDateString()}</div>
                  </td>
                  <td>
                    <code>{ev.requested}</code>
                    {ev.strategy && <div className="meta-text">Strategy: {ev.strategy}</div>}
                  </td>
                  <td>
                    <strong>{ev.selectedProvider}</strong>
                    <div className="meta-text">{ev.selectedModel}</div>
                  </td>
                  <td>
                    {ev.costAmount != null ? (
                      <div>
                        <strong>${ev.costAmount.toFixed(4)}</strong>
                        {ev.costBasis === 'estimate' && (
                          <span className="badge badge-warning" style={{ marginLeft: '4px', fontSize: '0.7rem' }}>
                            est
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="badge badge-secondary" style={{ fontSize: '0.75rem' }}>
                        unknown
                      </span>
                    )}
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
                      {ev.status}
                    </span>
                  </td>
                  <td>
                    {ev.latencyMs} ms
                    {ev.ttftMs && <div className="meta-text">TTFT: {ev.ttftMs}ms</div>}
                  </td>
                  <td>
                    {ev.tokensIn !== null || ev.tokensOut !== null ? (
                      <span>
                        {ev.tokensIn ?? 0} / {ev.tokensOut ?? 0}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <span className="badge badge-attempts">
                      {ev.attempts?.length || ev.fallbackCount + 1} try
                      {ev.fallbackCount > 0 ? ` (${ev.fallbackCount} fallback)` : ''}
                    </span>
                  </td>
                  <td>
                    <button className="btn btn-ghost btn-xs" onClick={() => handleOpenTrail(ev)}>
                      Drill-down →
                    </button>
                  </td>
                </tr>
              ))}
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
                Served by: <strong>{selectedEvent.selectedProvider}</strong> (
                {selectedEvent.selectedModel})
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
