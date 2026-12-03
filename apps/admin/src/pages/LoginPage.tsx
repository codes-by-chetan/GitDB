import { useState } from 'react';
import { AdminApiError } from '../api/client.js';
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
        await loginWithBootstrap(bootstrapToken);
      } else {
        await loginWithPassword(username, password);
      }
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Login failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-shell">
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>GitDB Admin Sign In</h2>
          <span className="badge badge-warn">{setupState?.lifecycleState ?? 'connecting'}</span>
        </div>
        <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>
          {setupState?.lifecycleState === 'awaiting-github-setup'
            ? 'Complete cold-start bootstrap to link your private GitHub storage repository.'
            : 'Authenticate to manage collections, API access keys, and runtime memory.'}
        </p>

        {isBootstrap && (
          <div className="row" style={{ marginBottom: 12 }}>
            <button
              type="button"
              className={`btn ${mode === 'bootstrap' ? 'btn-primary' : ''}`}
              onClick={() => setMode('bootstrap')}
            >
              Bootstrap Token
            </button>
            <button
              type="button"
              className={`btn ${mode === 'password' ? 'btn-primary' : ''}`}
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
                placeholder="Printed in server startup logs or GITDB_BOOTSTRAP_TOKEN"
                required
              />
            </div>
          ) : (
            <div>
              <label htmlFor="adminUsername">Username</label>
              <input
                id="adminUsername"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
              <label htmlFor="adminPassword">Password</label>
              <input
                id="adminPassword"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
          )}

          <div style={{ marginTop: 18 }}>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Signing in...' : 'Sign In'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
