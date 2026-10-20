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
import { RouterProvider, useRouter } from './router.js';
import type { HealthStatus, ProviderSummaryItem } from './types.js';

function DashboardApp() {
  const { pathname, tab, providerId, isOAuthCallback, isLogin, navigate } = useRouter();
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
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

  // Synchronize document.title with active tab / provider
  useEffect(() => {
    const titles: Record<TabKey, string> = {
      overview: 'Manifold Gateway · Overview',
      providers: providerId
        ? `Manifold Gateway · ${providerId.charAt(0).toUpperCase() + providerId.slice(1)}`
        : 'Manifold Gateway · Providers',
      combos: 'Manifold Gateway · Combos',
      keys: 'Manifold Gateway · API Keys',
      usage: 'Manifold Gateway · Usage',
      settings: 'Manifold Gateway · Settings',
    };
    document.title = titles[tab] || 'Manifold Gateway';
  }, [tab, providerId]);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // Ignore logout errors
    } finally {
      setIsAuthenticated(false);
      navigate('/login');
    }
  };

  const handleSelectTab = (targetTab: TabKey, targetProviderId?: string) => {
    if (targetTab === 'providers' && targetProviderId) {
      navigate(`/providers/${targetProviderId}`);
    } else {
      navigate(`/${targetTab}`);
    }
  };

  const handleSelectProvider = (targetProviderId: string) => {
    navigate(`/providers/${targetProviderId}`);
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
  if (isOAuthCallback) {
    return (
      <OAuthCallbackPage
        onSuccess={() => {
          setIsAuthenticated(true);
          navigate('/providers');
          void checkAuth();
        }}
        onCancel={() => {
          navigate('/providers');
          void checkAuth();
        }}
      />
    );
  }

  // 2. Unauthenticated or Login route: render Login Page
  if (!isAuthenticated || isLogin) {
    return (
      <div className="app-login-screen">
        <LoginPage
          onLoginSuccess={() => {
            setIsAuthenticated(true);
            const redirectPath = pathname === '/login' ? '/overview' : pathname;
            navigate(redirectPath);
          }}
        />
      </div>
    );
  }

  // 3. Authenticated: render full Dashboard with proper router path
  return (
    <div className="dashboard-layout">
      <Navbar
        activeTab={tab}
        onSelectTab={handleSelectTab}
        onLogout={handleLogout}
        environment={environment}
      />

      <StaleBanner configStale={healthReady?.config_stale} isReady={healthReady?.status === 'ok'} />

      <main className="main-content">
        {tab === 'overview' && <OverviewPage onNavigate={handleSelectTab} />}
        {tab === 'providers' && (
          providerId ? (
            <ProviderDetailPage
              presetId={providerId}
              onBack={() => navigate('/providers')}
            />
          ) : (
            <ProvidersPage
              onSelectProvider={handleSelectProvider}
              onOpenCommandPalette={() => setCommandPaletteOpen(true)}
              healthOk={healthReady?.status === 'ok'}
            />
          )
        )}
        {tab === 'combos' && <CombosPage />}
        {tab === 'keys' && <KeysPage />}
        {tab === 'usage' && <UsagePage />}
        {tab === 'settings' && <SettingsPage />}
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

export function App() {
  return (
    <RouterProvider>
      <DashboardApp />
    </RouterProvider>
  );
}

export default App;
