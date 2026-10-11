import { useState, useEffect } from 'react';

interface HealthStatus {
  status: string;
  reason?: string;
  snapshot_age_ms?: number;
  config_stale?: boolean;
}

function App() {
  const [liveStatus, setLiveStatus] = useState<string>('checking...');
  const [readyStatus, setReadyStatus] = useState<HealthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function checkHealth() {
      try {
        const liveRes = await fetch('/health/live');
        const liveData = (await liveRes.json()) as { status: string };
        setLiveStatus(liveData.status);

        const readyRes = await fetch('/health/ready');
        const readyData = (await readyRes.json()) as HealthStatus;
        setReadyStatus(readyData);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to connect');
      }
    }
    void checkHealth();
  }, []);

  return (
    <div className="app">
      <div className="container">
        <div className="logo-section">
          <div className="logo-icon">
            <svg width="48" height="48" viewBox="0 0 48 48" fill="none">
              <rect width="48" height="48" rx="12" fill="url(#grad)" />
              <path d="M14 24L20 18L26 24L20 30Z" fill="white" opacity="0.9" />
              <path d="M22 24L28 18L34 24L28 30Z" fill="white" opacity="0.7" />
              <defs>
                <linearGradient id="grad" x1="0" y1="0" x2="48" y2="48">
                  <stop stopColor="#6366f1" />
                  <stop offset="1" stopColor="#8b5cf6" />
                </linearGradient>
              </defs>
            </svg>
          </div>
          <h1>Manifold</h1>
          <p className="subtitle">Personal AI Gateway</p>
        </div>

        <div className="status-cards">
          <div className={`status-card ${liveStatus === 'ok' ? 'healthy' : 'unhealthy'}`}>
            <div className="status-indicator" />
            <div>
              <span className="status-label">Liveness</span>
              <span className="status-value">{liveStatus}</span>
            </div>
          </div>

          <div className={`status-card ${readyStatus?.status === 'ok' ? 'healthy' : 'unhealthy'}`}>
            <div className="status-indicator" />
            <div>
              <span className="status-label">Readiness</span>
              <span className="status-value">
                {readyStatus ? readyStatus.status : 'checking...'}
              </span>
              {readyStatus?.reason && <span className="status-reason">{readyStatus.reason}</span>}
            </div>
          </div>
        </div>

        {error && (
          <div className="error-banner">
            <span>⚠️</span> {error}
          </div>
        )}

        <div className="info-section">
          <p>
            This gateway is running but the admin dashboard is not yet available.
            <br />
            It will be built in <strong>Phase 5</strong>.
          </p>
          <div className="endpoints">
            <code>GET /health/live</code>
            <code>GET /health/ready</code>
            <code>GET /v1/models</code>
            <code>POST /v1/chat/completions</code>
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
