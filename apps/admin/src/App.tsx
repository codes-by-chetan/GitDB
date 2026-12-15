import { useEffect, useState, type ReactNode } from 'react';
import {
  GitDbLogo,
  IconCpu,
  IconDatabase,
  IconExternalLink,
  IconGitBranch,
  IconGlobe,
  IconHardDrive,
  IconKey,
  IconLogOut,
  IconOverview,
  IconPanelLeft,
  IconRefresh,
  IconSliders,
  IconTerminal,
  IconUsers,
  IconWand,
} from './components/Icons.js';
import { ApiKeysPage } from './pages/ApiKeysPage.js';
import { LoadingSpinner } from './components/Loading.js';
import { CacheMemoryPage } from './pages/CacheMemoryPage.js';
import { CollectionsPage } from './pages/CollectionsPage.js';
import { GitHubConnectionPage } from './pages/GitHubConnectionPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { LogsPage } from './pages/LogsPage.js';
import { NetworkAccessPage } from './pages/NetworkAccessPage.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { SecurityUsersPage } from './pages/SecurityUsersPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { SetupPage } from './pages/SetupPage.js';
import { StoragePage } from './pages/StoragePage.js';
import { SyncPage } from './pages/SyncPage.js';
import { SessionProvider, useSession } from './state/session.js';
import { usePersistedBoolean } from './state/ui-prefs.js';

export type RoutePath =
  | '/overview'
  | '/collections'
  | '/connection'
  | '/storage'
  | '/sync'
  | '/keys'
  | '/security/users'
  | '/security/network'
  | '/cache'
  | '/logs'
  | '/settings'
  | '/setup';

interface NavGroup {
  label: string;
  items: Array<{ path: RoutePath; label: string; icon: ReactNode }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Database',
    items: [
      { path: '/overview', label: 'Overview', icon: <IconOverview /> },
      { path: '/collections', label: 'Collections & Docs', icon: <IconDatabase /> },
    ],
  },
  {
    label: 'Persistence & Sync',
    items: [
      { path: '/connection', label: 'GitHub Connection', icon: <IconGitBranch /> },
      { path: '/storage', label: 'Storage Engine', icon: <IconHardDrive /> },
      { path: '/sync', label: 'Sync Manager', icon: <IconRefresh /> },
    ],
  },
  {
    label: 'Runtime & Access',
    items: [
      { path: '/keys', label: 'API Access Keys', icon: <IconKey /> },
      { path: '/security/users', label: 'DB Users & Roles', icon: <IconUsers /> },
      { path: '/security/network', label: 'IP Whitelist', icon: <IconGlobe /> },
      { path: '/cache', label: 'Cache & Memory', icon: <IconCpu /> },
      { path: '/logs', label: 'Logs & Monitoring', icon: <IconTerminal /> },
      { path: '/settings', label: 'Server Settings', icon: <IconSliders /> },
    ],
  },
  {
    label: 'Provisioning',
    items: [{ path: '/setup', label: 'Setup Wizard', icon: <IconWand /> }],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

function resolveInitialRoute(): RoutePath {
  const p = window.location.pathname;
  const matched = ALL_NAV_ITEMS.find((item) => item.path === p);
  return matched ? matched.path : '/overview';
}

function DashboardShell() {
  const { loading, authenticated, setupState, user, logout } = useSession();
  const [route, setRoute] = useState<RoutePath>(resolveInitialRoute);
  const [sidebarCollapsed, toggleSidebar] = usePersistedBoolean('gitdb.ui.sidebarCollapsed', false);

  const navigate = (next: RoutePath): void => {
    if (window.location.pathname !== next) {
      window.history.pushState({}, '', next);
    }
    setRoute(next);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleSidebar]);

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
      <div className="login-backdrop">
        <div className="login-card" style={{ textAlign: 'center' }}>
          <div style={{ display: 'inline-flex', marginBottom: 12 }}>
            <GitDbLogo size={36} />
          </div>
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <LoadingSpinner size="md" label="Connecting to GitDB Control Plane..." />
          </div>
        </div>
      </div>
    );
  }

  if (!authenticated) {
    return <LoginPage />;
  }

  const activeNav = ALL_NAV_ITEMS.find((item) => item.path === route);
  const isReady = setupState?.lifecycleState === 'ready';
  const statusClass =
    setupState?.lifecycleState === 'ready'
      ? 'ok'
      : setupState?.lifecycleState === 'degraded'
        ? 'err'
        : 'warn';

  return (
    <div className={`layout ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      <aside className="sidebar" aria-hidden={sidebarCollapsed}>
        <div className="brand-bar">
          <div className="brand-id">
            <GitDbLogo size={30} />
            <div>
              <div className="brand-title">GitDB</div>
              <div className="brand-sub">Studio Control Plane</div>
            </div>
          </div>
          <span className={`badge ${isReady ? 'badge-ok' : 'badge-warn'}`}>
            {isReady ? 'Live' : 'Setup'}
          </span>
        </div>

        <div className="workspace-pill">
          <div className="workspace-pill-top">
            <span
              className="workspace-repo"
              title={setupState?.repository ?? 'Unlinked repository'}
            >
              {setupState?.repository ?? 'No repository linked'}
            </span>
            <span className={`status-dot ${statusClass}`} />
          </div>
          <div className="workspace-meta">
            <IconGitBranch size={12} />
            <span>{setupState?.branch ?? '—'}</span>
            <span>·</span>
            <span>{setupState?.lifecycleState ?? 'booting'}</span>
          </div>
        </div>

        {NAV_GROUPS.map((group) => (
          <div className="nav-group" key={group.label}>
            <div className="nav-group-label">{group.label}</div>
            {group.items.map((item) => (
              <button
                key={item.path}
                type="button"
                className={`nav-btn ${route === item.path ? 'active' : ''}`}
                onClick={() => navigate(item.path)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        ))}

        <div className="sidebar-footer">
          <div className="row" style={{ justifyContent: 'space-between', padding: '0 4px' }}>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Operator</span>
            <span className="mono" style={{ color: 'var(--text)' }}>
              {user ?? 'admin'}
            </span>
          </div>
          <button
            type="button"
            className="btn"
            style={{ width: '100%' }}
            onClick={() => void logout()}
          >
            <IconLogOut size={14} />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-crumbs">
            <button
              type="button"
              className="btn btn-sm btn-ghost sidebar-toggle-btn"
              onClick={toggleSidebar}
              title={sidebarCollapsed ? 'Expand sidebar (Ctrl+B)' : 'Collapse sidebar (Ctrl+B)'}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!sidebarCollapsed}
            >
              <IconPanelLeft size={15} />
            </button>
            {sidebarCollapsed && (
              <span style={{ display: 'inline-flex', alignItems: 'center', marginRight: 2 }}>
                <GitDbLogo size={20} />
              </span>
            )}
            <span>Workspace</span>
            <span>/</span>
            <strong>{activeNav?.label ?? 'Overview'}</strong>
            {setupState?.repository && (
              <span className="badge badge-neutral" style={{ marginLeft: 8 }}>
                {setupState.repository}@{setupState.branch ?? 'main'}
              </span>
            )}
          </div>

          <div className="topbar-actions">
            <a
              href="/api/v1/openapi.json"
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm btn-ghost"
            >
              <span>OpenAPI Spec</span>
              <IconExternalLink size={13} />
            </a>
            {route !== '/collections' && isReady && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => navigate('/collections')}
              >
                <IconDatabase size={13} />
                <span>Open Data Studio</span>
              </button>
            )}
          </div>
        </header>

        <main className="main-content" key={route}>
          {route === '/setup' && <SetupPage onComplete={() => navigate('/overview')} />}
          {route === '/overview' && <OverviewPage onNavigate={navigate} />}
          {route === '/connection' && <GitHubConnectionPage />}
          {route === '/storage' && <StoragePage />}
          {route === '/collections' && <CollectionsPage />}
          {route === '/keys' && <ApiKeysPage />}
          {route === '/security/users' && <SecurityUsersPage />}
          {route === '/security/network' && <NetworkAccessPage />}
          {route === '/cache' && <CacheMemoryPage />}
          {route === '/sync' && <SyncPage />}
          {route === '/logs' && <LogsPage />}
          {route === '/settings' && <SettingsPage />}
        </main>
      </div>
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
