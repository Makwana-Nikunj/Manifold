import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { Navbar, StaleBanner, type TabKey } from './components/Navbar.js';
import { LoadingSpinner } from './components/StateViews.js';
import { CombosPage } from './pages/CombosPage.js';
import { KeysPage } from './pages/KeysPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { ModelsPage } from './pages/ModelsPage.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { ProvidersPage } from './pages/ProvidersPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { UsagePage } from './pages/UsagePage.js';
import type { HealthStatus } from './types.js';

export function App() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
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

  useEffect(() => {
    void checkAuth();
    void checkHealth();
  }, [checkAuth, checkHealth]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void fetchEnvironment();

    // Poll health status every 30s or on window focus
    const interval = setInterval(checkHealth, 30_000);
    const onFocus = () => void checkHealth();
    window.addEventListener('focus', onFocus);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [isAuthenticated, checkHealth, fetchEnvironment]);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // Ignore logout errors
    } finally {
      setIsAuthenticated(false);
    }
  };

  // 1. Initial auth check loading state
  if (isAuthenticated === null) {
    return (
      <div className="app-loading-screen">
        <LoadingSpinner text="Connecting to Manifold Gateway..." />
      </div>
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
        onSelectTab={setActiveTab}
        onLogout={handleLogout}
        environment={environment}
      />

      <StaleBanner configStale={healthReady?.config_stale} isReady={healthReady?.status === 'ok'} />

      <main className="main-content">
        {activeTab === 'overview' && <OverviewPage onNavigate={setActiveTab} />}
        {activeTab === 'providers' && <ProvidersPage />}
        {activeTab === 'models' && <ModelsPage />}
        {activeTab === 'combos' && <CombosPage />}
        {activeTab === 'keys' && <KeysPage />}
        {activeTab === 'usage' && <UsagePage />}
        {activeTab === 'settings' && <SettingsPage />}
      </main>
    </div>
  );
}

export default App;
