import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Modal } from '../components/Modal.js';
import { EmptyState, ErrorState, LoadingSpinner } from '../components/StateViews.js';
import type { UsageEvent } from '../types.js';

export function UsagePage() {
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [filterProvider, setFilterProvider] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');

  // Selected event for attempt trail modal
  const [selectedEvent, setSelectedEvent] = useState<UsageEvent | null>(null);

  const fetchEvents = async (cursor?: string, append = false) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError(null);

    try {
      const res = await api.getUsage({
        limit: 25,
        cursor,
        provider: filterProvider || undefined,
        status: filterStatus ? Number(filterStatus) : undefined,
      });

      if (append) {
        setEvents((prev) => [...prev, ...res.items]);
      } else {
        setEvents(res.items);
      }
      setNextCursor(res.nextCursor);
    } catch (err: any) {
      setError(err.message || 'Failed to fetch usage logs');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void fetchEvents();
  }, [filterProvider, filterStatus]);

  const handleLoadMore = () => {
    if (nextCursor) {
      void fetchEvents(nextCursor, true);
    }
  };

  if (loading && events.length === 0) return <LoadingSpinner text="Loading usage logs..." />;
  if (error && events.length === 0)
    return <ErrorState message={error} onRetry={() => fetchEvents()} />;

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>Usage & Inference Events</h2>
          <p className="page-subtitle">
            Keyset-paginated inference requests, latency logs, and candidate attempt trails
          </p>
        </div>

        {/* Filters */}
        <div className="filters-row">
          <select
            className="form-control form-control-sm"
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
          >
            <option value="">All Statuses</option>
            <option value="200">200 OK</option>
            <option value="429">429 Rate Limited</option>
            <option value="502">502 Upstream Failed</option>
            <option value="504">504 Deadline Exceeded</option>
          </select>

          <button className="btn btn-secondary btn-sm" onClick={() => fetchEvents()}>
            Refresh
          </button>
        </div>
      </div>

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
                <th>Status</th>
                <th>Latency</th>
                <th>Tokens (In/Out)</th>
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
                  </td>
                  <td>
                    <strong>{ev.selectedProvider}</strong>
                    <div className="meta-text">{ev.selectedModel}</div>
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
                    <button className="btn btn-ghost btn-xs" onClick={() => setSelectedEvent(ev)}>
                      Trail →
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

      {/* Attempt Trail Modal */}
      {selectedEvent && (
        <Modal
          title={`Attempt Trail: ${selectedEvent.requestId}`}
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
                Overall Status: <strong>{selectedEvent.status}</strong> ({selectedEvent.latencyMs}{' '}
                ms)
              </div>
            </div>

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
