import { useState } from 'react';
import { AdminApiError } from '../api/client.js';
import { GitDbLogo, IconShield } from '../components/Icons.js';
import { LoadingSpinner } from '../components/Loading.js';
import { useSession } from '../state/session.js';

export function LoginPage() {
  const { setupState, loginWithBootstrap, loginWithPassword } = useSession();
  const isBootstrap = Boolean(setupState?.isBootstrapActive);

  const [mode, setMode] = useState<'bootstrap' | 'password'>(
    isBootstrap ? 'bootstrap' : 'password'
  );
  const [bootstrapToken, setBootstrapToken] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (): Promise<void> => {
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'bootstrap') {
        await loginWithBootstrap(bootstrapToken.trim());
      } else {
        await loginWithPassword(username.trim(), password);
      }
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const isAwaitingSetup = setupState?.lifecycleState === 'awaiting-github-setup';

  return (
    <div className="login-backdrop">
      <div className="login-card">
        <div
          className="row"
          style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}
        >
          <div className="row" style={{ gap: 12 }}>
            <GitDbLogo size={38} />
            <div>
              <h2 style={{ margin: 0, fontSize: 19 }}>GitDB Studio</h2>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Control Plane Auth</div>
            </div>
          </div>
          <span className={`badge ${isAwaitingSetup ? 'badge-warn' : 'badge-accent'}`}>
            {setupState?.lifecycleState ?? 'connecting'}
          </span>
        </div>

        <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 0, marginBottom: 18 }}>
          {isAwaitingSetup
            ? 'Authenticate with your one-time bootstrap token to connect your private GitHub storage repository.'
            : 'Sign in with your administrator credentials to manage collections, API keys, and memory.'}
        </p>

        {isBootstrap && (
          <div className="segmented" style={{ width: '100%', marginBottom: 16 }}>
            <button
              type="button"
              className={`seg-btn ${mode === 'bootstrap' ? 'active' : ''}`}
              style={{ flex: 1, justifyContent: 'center' }}
              onClick={() => setMode('bootstrap')}
            >
              Bootstrap Token
            </button>
            <button
              type="button"
              className={`seg-btn ${mode === 'password' ? 'active' : ''}`}
              style={{ flex: 1, justifyContent: 'center' }}
              onClick={() => setMode('password')}
            >
              Admin Password
            </button>
          </div>
        )}

        {error && <div className="banner banner-err">{error}</div>}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
        >
          {mode === 'bootstrap' ? (
            <div>
              <label htmlFor="bootstrapToken">Single-Use Bootstrap Token</label>
              <input
                id="bootstrapToken"
                type="password"
                value={bootstrapToken}
                onChange={(e) => setBootstrapToken(e.target.value)}
                placeholder="Printed in server logs or GITDB_BOOTSTRAP_TOKEN"
                autoFocus
                required
              />
            </div>
          ) : (
            <div>
              <label htmlFor="adminUsername">Admin Username</label>
              <input
                id="adminUsername"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoFocus
                required
              />
              <label htmlFor="adminPassword">Admin Password</label>
              <input
                id="adminPassword"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
          )}

          <div style={{ marginTop: 20 }}>
            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', padding: '10px 16px' }}
              disabled={submitting}
            >
              {submitting ? (
                <>
                  <LoadingSpinner size="sm" />
                  <span>Verifying session…</span>
                </>
              ) : (
                <>
                  <IconShield size={15} />
                  <span>Sign In to GitDB Studio</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
