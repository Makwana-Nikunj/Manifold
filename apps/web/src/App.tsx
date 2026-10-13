import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { CommandPalette } from './components/CommandPalette.js';
import { Navbar, StaleBanner, type TabKey } from './components/Navbar.js';
import { LoadingSpinner } from './components/StateViews.js';
import { CombosPage } from './pages/CombosPage.js';
import { KeysPage } from './pages/KeysPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { OAuthCallbackPage } from './pages/OAuthCallbackPage.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { ProviderDetailPage } from './pages/ProviderDetailPage.js';
import { ProvidersPage } from './pages/ProvidersPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { UsagePage } from './pages/UsagePage.js';
import type { HealthStatus, ProviderSummaryItem } from './types.js';

export function App() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [summaryProviders, setSummaryProviders] = useState<ProviderSummaryItem[]>([]);
  const [healthReady, setHealthReady] = useState<HealthStatus | null>(null);
  const [environment, setEnvironment] = useState<string>('dev');

  // Verify admin session on mount
  const checkAuth = useCallback(async () => {
    try {
      const res = await api.me();
      setIsAuthenticated(res.authenticated);
    } catch {
      setIsAuthenticated(false);
    }
  }, []);

  // Poll health readiness for the stale banner (FR-9.4)
  const checkHealth = useCallback(async () => {
    try {
      const ready = await api.getHealthReady();
      setHealthReady(ready);
    } catch {
      setHealthReady({ status: 'not_ready', config_stale: true });
    }
  }, []);

  const fetchEnvironment = useCallback(async () => {
    try {
      const settings = await api.getSettings();
      setEnvironment(settings.environment);
    } catch {
      // Fallback
    }
  }, []);

  const fetchSummaryProviders = useCallback(async () => {
    try {
      const res = await api.getProvidersSummary();
      setSummaryProviders(res.providers || []);
    } catch {
      // Fallback
    }
  }, []);

  useEffect(() => {
    void checkAuth();
    void checkHealth();
  }, [checkAuth, checkHealth]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void fetchEnvironment();
    void fetchSummaryProviders();

    // Poll health status every 30s or on window focus
    const interval = setInterval(checkHealth, 30_000);
    const onFocus = () => void checkHealth();
    window.addEventListener('focus', onFocus);

    // Global Ctrl+K listener for Command Palette
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [isAuthenticated, checkHealth, fetchEnvironment, fetchSummaryProviders]);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // Ignore logout errors
    } finally {
      setIsAuthenticated(false);
    }
  };

  const handleSelectTab = (tab: TabKey) => {
    setActiveTab(tab);
    setSelectedProviderId(null);
  };

  const handleSelectProvider = (providerId: string) => {
    setActiveTab('providers');
    setSelectedProviderId(providerId);
  };

  // 1. Initial auth check loading state
  if (isAuthenticated === null) {
    return (
      <div className="app-loading-screen">
        <LoadingSpinner text="Connecting to Manifold Gateway..." />
      </div>
    );
  }

  // Check if we are handling an OAuth callback redirect (§5.3, Phase 18)
  const isOAuthCallback =
    window.location.pathname.includes('/oauth/callback') ||
    (window.location.search.includes('code=') && window.location.search.includes('state='));

  if (isOAuthCallback) {
    return (
      <OAuthCallbackPage
        onSuccess={() => {
          setIsAuthenticated(true);
          setActiveTab('providers');
          void checkAuth();
        }}
        onCancel={() => {
          setActiveTab('providers');
          void checkAuth();
        }}
      />
    );
  }

  // 2. Unauthenticated: render Login Page
  if (!isAuthenticated) {
    return (
      <div className="app-login-screen">
        <LoginPage onLoginSuccess={() => setIsAuthenticated(true)} />
      </div>
    );
  }

  // 3. Authenticated: render full Dashboard
  return (
    <div className="dashboard-layout">
      <Navbar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onLogout={handleLogout}
        environment={environment}
      />

      <StaleBanner configStale={healthReady?.config_stale} isReady={healthReady?.status === 'ok'} />

      <main className="main-content">
        {activeTab === 'overview' && <OverviewPage onNavigate={handleSelectTab} />}
        {activeTab === 'providers' && (
          selectedProviderId ? (
            <ProviderDetailPage
              presetId={selectedProviderId}
              onBack={() => setSelectedProviderId(null)}
            />
          ) : (
            <ProvidersPage
              onSelectProvider={handleSelectProvider}
              onOpenCommandPalette={() => setCommandPaletteOpen(true)}
              healthOk={healthReady?.status === 'ok'}
            />
          )
        )}
        {activeTab === 'combos' && <CombosPage />}
        {activeTab === 'keys' && <KeysPage />}
        {activeTab === 'usage' && <UsagePage />}
        {activeTab === 'settings' && <SettingsPage />}
      </main>

      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        providers={summaryProviders}
        onSelectProvider={handleSelectProvider}
        onSelectTab={handleSelectTab}
      />
    </div>
  );
}

export default App;
