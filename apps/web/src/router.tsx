import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { TabKey } from './components/Navbar.js';

export interface RouteState {
  pathname: string;
  tab: TabKey;
  providerId: string | null;
  isOAuthCallback: boolean;
  isLogin: boolean;
}

export interface RouterContextValue extends RouteState {
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

export function parseRoute(rawPath: string): RouteState {
  const cleanPath = (rawPath || '/').split('?')[0] ?? '/';
  const pathOnly = cleanPath.split('#')[0] ?? '/';
  const pathname = pathOnly.replace(/\/+$/, '') || '/';

  // 1. OAuth Callback (§5.3)
  if (
    pathname.startsWith('/oauth/callback') ||
    (typeof window !== 'undefined' &&
      window.location.search.includes('code=') &&
      window.location.search.includes('state='))
  ) {
    return {
      pathname,
      tab: 'providers',
      providerId: null,
      isOAuthCallback: true,
      isLogin: false,
    };
  }

  // 2. Login Page
  if (pathname === '/login') {
    return {
      pathname,
      tab: 'overview',
      providerId: null,
      isOAuthCallback: false,
      isLogin: true,
    };
  }

  // 3. Provider detail route: /provider/:id or /providers/:id
  const providerDetailMatch = pathname.match(/^\/(?:providers?|provider)\/([^/]+)$/i);
  if (providerDetailMatch && providerDetailMatch[1]) {
    return {
      pathname,
      tab: 'providers',
      providerId: decodeURIComponent(providerDetailMatch[1]),
      isOAuthCallback: false,
      isLogin: false,
    };
  }

  // 4. Provider catalog route: /providers or /provider
  if (pathname === '/providers' || pathname === '/provider') {
    return {
      pathname,
      tab: 'providers',
      providerId: null,
      isOAuthCallback: false,
      isLogin: false,
    };
  }

  // 5. Combos route: /combos or /combo
  if (pathname === '/combos' || pathname === '/combo') {
    return {
      pathname,
      tab: 'combos',
      providerId: null,
      isOAuthCallback: false,
      isLogin: false,
    };
  }

  // 6. Keys route: /keys or /api-keys or /key
  if (pathname === '/keys' || pathname === '/api-keys' || pathname === '/key') {
    return {
      pathname,
      tab: 'keys',
      providerId: null,
      isOAuthCallback: false,
      isLogin: false,
    };
  }

  // 7. Usage route: /usage or /logs or /activity
  if (pathname === '/usage' || pathname === '/logs' || pathname === '/activity') {
    return {
      pathname,
      tab: 'usage',
      providerId: null,
      isOAuthCallback: false,
      isLogin: false,
    };
  }

  // 8. Settings route: /settings or /setting
  if (pathname === '/settings' || pathname === '/setting') {
    return {
      pathname,
      tab: 'settings',
      providerId: null,
      isOAuthCallback: false,
      isLogin: false,
    };
  }

  // 9. Overview route: /overview or / (or fallback for unknown routes)
  return {
    pathname: pathname === '/' ? '/overview' : pathname,
    tab: 'overview',
    providerId: null,
    isOAuthCallback: false,
    isLogin: false,
  };
}

const RouterContext = createContext<RouterContextValue | null>(null);

export function useRouter(): RouterContextValue {
  const ctx = useContext(RouterContext);
  if (!ctx) {
    throw new Error('useRouter must be used within a <RouterProvider />');
  }
  return ctx;
}

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const [currentPath, setCurrentPath] = useState<string>(() => {
    if (typeof window === 'undefined') return '/overview';
    const path = window.location.pathname;
    return path === '/' ? '/overview' : path;
  });

  // Keep browser URL aligned if visited at root '/'
  useEffect(() => {
    if (window.location.pathname === '/') {
      window.history.replaceState(null, '', '/overview');
      setCurrentPath('/overview');
    }
  }, []);

  // Listen to browser Back/Forward (popstate)
  useEffect(() => {
    const handlePopState = () => {
      const p = window.location.pathname;
      setCurrentPath(p === '/' ? '/overview' : p);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = (to: string, options?: { replace?: boolean }) => {
    const target = to.startsWith('/') ? to : `/${to}`;
    if (options?.replace) {
      window.history.replaceState(null, '', target);
    } else {
      window.history.pushState(null, '', target);
    }
    setCurrentPath(target);
    try {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      // Fallback
    }
  };

  const parsed = useMemo(() => parseRoute(currentPath), [currentPath]);

  const value = useMemo<RouterContextValue>(() => {
    return {
      ...parsed,
      navigate,
    };
  }, [parsed]);

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export interface LinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  to: string;
  replace?: boolean;
}

export function Link({ to, replace, onClick, children, ...rest }: LinkProps) {
  const { navigate } = useRouter();

  return (
    <a
      href={to}
      onClick={(e) => {
        // Allow standard browser behaviors (Ctrl+click, Cmd+click, middle click) to open in a new tab natively
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) {
          e.preventDefault();
          onClick?.(e);
          navigate(to, { replace });
        }
      }}
      {...rest}
    >
      {children}
    </a>
  );
}
