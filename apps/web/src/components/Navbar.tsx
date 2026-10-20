import React from 'react';
import { Link } from '../router.js';

export type TabKey = 'overview' | 'providers' | 'combos' | 'keys' | 'usage' | 'settings';

interface NavbarProps {
  activeTab: TabKey;
  onSelectTab: (tab: TabKey) => void;
  onLogout: () => void;
  environment?: string;
}

export function Navbar({ activeTab, onSelectTab, onLogout, environment }: NavbarProps) {
  const tabs: Array<{ key: TabKey; path: string; label: string }> = [
    { key: 'overview', path: '/overview', label: 'Overview' },
    { key: 'providers', path: '/providers', label: 'Providers' },
    { key: 'combos', path: '/combos', label: 'Combos' },
    { key: 'keys', path: '/keys', label: 'API Keys' },
    { key: 'usage', path: '/usage', label: 'Usage' },
    { key: 'settings', path: '/settings', label: 'Settings' },
  ];

  return (
    <header className="navbar">
      <div className="navbar-container">
        <Link
          to="/overview"
          className="navbar-brand"
          onClick={() => onSelectTab('overview')}
        >
          <div className="navbar-logo">
            <svg width="28" height="28" viewBox="0 0 48 48" fill="none">
              <rect width="48" height="48" rx="10" fill="url(#nav-grad)" />
              <path d="M14 24L20 18L26 24L20 30Z" fill="white" opacity="0.9" />
              <path d="M22 24L28 18L34 24L28 30Z" fill="white" opacity="0.7" />
              <defs>
                <linearGradient id="nav-grad" x1="0" y1="0" x2="48" y2="48">
                  <stop stopColor="#6366f1" />
                  <stop offset="1" stopColor="#8b5cf6" />
                </linearGradient>
              </defs>
            </svg>
          </div>
          <span className="navbar-title">Manifold</span>
          {environment && (
            <span className={`badge badge-env badge-${environment}`}>
              {environment.toUpperCase()}
            </span>
          )}
        </Link>

        <nav className="navbar-nav">
          {tabs.map((tab) => (
            <Link
              key={tab.key}
              to={tab.path}
              className={`nav-link ${activeTab === tab.key ? 'active' : ''}`}
              onClick={() => onSelectTab(tab.key)}
            >
              {tab.label}
            </Link>
          ))}
        </nav>

        <div className="navbar-actions">
          <button className="btn btn-ghost btn-sm" onClick={onLogout}>
            Logout
          </button>
        </div>
      </div>
    </header>
  );
}

export function StaleBanner({ configStale, isReady }: { configStale?: boolean; isReady: boolean }) {
  if (!configStale && isReady) return null;

  return (
    <div className="stale-banner">
      <div className="stale-banner-content">
        <span className="banner-icon">⚠️</span>
        <span>
          {!isReady
            ? 'Gateway database connection or snapshot is currently not ready. Inference fallback may be degraded.'
            : 'Configuration snapshot is stale. Background refresh is currently retrying.'}
        </span>
      </div>
    </div>
  );
}
