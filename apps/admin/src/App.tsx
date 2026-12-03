import { useEffect, useState } from 'react';
import { ApiKeysPage } from './pages/ApiKeysPage.js';
import { CacheMemoryPage } from './pages/CacheMemoryPage.js';
import { CollectionsPage } from './pages/CollectionsPage.js';
import { GitHubConnectionPage } from './pages/GitHubConnectionPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { LogsPage } from './pages/LogsPage.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { SetupPage } from './pages/SetupPage.js';
import { StoragePage } from './pages/StoragePage.js';
import { SyncPage } from './pages/SyncPage.js';
import { SessionProvider, useSession } from './state/session.js';

type RoutePath =
  | '/setup'
  | '/overview'
  | '/connection'
  | '/storage'
  | '/collections'
  | '/keys'
  | '/cache'
  | '/sync'
  | '/logs'
  | '/settings';

const NAV_ITEMS: Array<{ path: RoutePath; label: string }> = [
  { path: '/setup', label: 'Setup Wizard' },
  { path: '/overview', label: 'Overview' },
  { path: '/connection', label: 'GitHub Connection' },
  { path: '/storage', label: 'Storage Engine' },
  { path: '/collections', label: 'Collections & Schemas' },
  { path: '/keys', label: 'API Access Keys' },
  { path: '/cache', label: 'Cache & Memory' },
  { path: '/sync', label: 'Sync Manager' },
  { path: '/logs', label: 'Logs & Monitoring' },
  { path: '/settings', label: 'Server Settings' },
];

function resolveInitialRoute(): RoutePath {
  const p = window.location.pathname;
  const matched = NAV_ITEMS.find((item) => item.path === p);
  return matched ? matched.path : '/overview';
}

function DashboardShell() {
  const { loading, authenticated, setupState, user, logout } = useSession();
  const [route, setRoute] = useState<RoutePath>(resolveInitialRoute);

  const navigate = (next: RoutePath): void => {
    window.history.pushState({}, '', next);
    setRoute(next);
  };

  useEffect(() => {
    const onPop = (): void => {
      setRoute(resolveInitialRoute());
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (authenticated && setupState?.lifecycleState === 'awaiting-github-setup') {
      navigate('/setup');
    }
  }, [authenticated, setupState?.lifecycleState]);

  if (loading) {
    return (
      <div className="login-shell">
        <div className="card">Loading GitDB Control Plane...</div>
      </div>
    );
  }

  if (!authenticated) {
    return <LoginPage />;
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-title">GitDB</span>
          <span
            className={`badge ${setupState?.lifecycleState === 'ready' ? 'badge-ok' : 'badge-warn'}`}
          >
            {setupState?.lifecycleState === 'ready' ? 'Ready' : 'Setup'}
          </span>
        </div>

        {NAV_ITEMS.map((item) => (
          <button
            key={item.path}
            type="button"
            className={`nav-btn ${route === item.path ? 'active' : ''}`}
            onClick={() => navigate(item.path)}
          >
            {item.label}
          </button>
        ))}

        <div style={{ marginTop: 'auto', paddingTop: 16, borderTop: '1px solid var(--border)' }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
            Signed in as <span className="mono">{user ?? 'admin'}</span>
          </div>
          <button
            type="button"
            className="btn"
            style={{ width: '100%' }}
            onClick={() => void logout()}
          >
            Sign Out
          </button>
        </div>
      </aside>

      <main className="main-content">
        {route === '/setup' && <SetupPage onComplete={() => navigate('/overview')} />}
        {route === '/overview' && <OverviewPage />}
        {route === '/connection' && <GitHubConnectionPage />}
        {route === '/storage' && <StoragePage />}
        {route === '/collections' && <CollectionsPage />}
        {route === '/keys' && <ApiKeysPage />}
        {route === '/cache' && <CacheMemoryPage />}
        {route === '/sync' && <SyncPage />}
        {route === '/logs' && <LogsPage />}
        {route === '/settings' && <SettingsPage />}
      </main>
    </div>
  );
}

export function App() {
  return (
    <SessionProvider>
      <DashboardShell />
    </SessionProvider>
  );
}
