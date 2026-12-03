import { useCallback, useEffect, useState } from 'react';
import {
  AdminApiError,
  adminFetch,
  setCsrfToken,
  type RepositorySummaryDto,
} from '../api/client.js';
import { useSession } from '../state/session.js';

export function SetupPage({ onComplete }: { onComplete: () => void }) {
  const { setupState, refreshSession } = useSession();

  const [patInput, setPatInput] = useState('');
  const [patVerified, setPatVerified] = useState(Boolean(setupState?.hasPat));
  const [verifiedLogin, setVerifiedLogin] = useState<string | null>(null);
  const [repos, setRepos] = useState<RepositorySummaryDto[]>([]);
  const [selectedFullName, setSelectedFullName] = useState('');
  const [customOwner, setCustomOwner] = useState('');
  const [customRepo, setCustomRepo] = useState('');
  const [createNewPrivate, setCreateNewPrivate] = useState(false);
  const [branch, setBranch] = useState('');
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminPassword, setAdminPassword] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadRepos = useCallback(async (): Promise<void> => {
    const res = await adminFetch<{ repositories: RepositorySummaryDto[] }>(
      '/admin/github/repositories'
    );
    setRepos(res.repositories);
    const firstPrivate = res.repositories.find((r) => r.private && r.permissions.push);
    if (firstPrivate) {
      setSelectedFullName((prev) => prev || firstPrivate.fullName);
      setBranch((prev) => prev || firstPrivate.defaultBranch);
    }
  }, []);

  useEffect(() => {
    if (!setupState?.hasPat || verifiedLogin) {
      return;
    }
    void (async () => {
      try {
        const res = await adminFetch<{ valid: boolean; login: string }>('/admin/github/verify', {
          method: 'POST',
          body: { store: false },
        });
        setPatVerified(res.valid);
        setVerifiedLogin(res.login);
        setCustomOwner((prev) => prev || res.login);
        await loadRepos();
      } catch {
        // Leave manual verification button active if cached PAT fails validation.
      }
    })();
  }, [setupState?.hasPat, verifiedLogin, loadRepos]);

  const handleVerifyPat = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const useStoredPat = Boolean(
        setupState?.hasEnvPat || (setupState?.hasPat && !patInput.trim())
      );
      const res = await adminFetch<{ valid: boolean; login: string; maskedPat: string | null }>(
        '/admin/github/verify',
        {
          method: 'POST',
          body: useStoredPat ? { store: false } : { pat: patInput.trim(), store: true },
        }
      );
      setPatVerified(res.valid);
      setVerifiedLogin(res.login);
      setCustomOwner((prev) => prev || res.login);
      await loadRepos();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'PAT verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const switchToCreateNewMode = (): void => {
    setCreateNewPrivate(true);
    setCustomOwner((prev) => prev || verifiedLogin || '');
    setCustomRepo((prev) => prev || 'gitdb-data');
  };

  const handleCompleteSetup = async (): Promise<void> => {
    setError(null);

    if (!setupState?.hasPat && !patInput.trim()) {
      setError('Enter and verify your GitHub Personal Access Token first.');
      return;
    }

    let owner = customOwner.trim();
    let repo = customRepo.trim();

    if (!createNewPrivate && selectedFullName.includes('/') && !owner && !repo) {
      const parts = selectedFullName.split('/');
      owner = parts[0] ?? '';
      repo = parts[1] ?? '';
    }

    if (!owner) {
      owner = verifiedLogin?.trim() ?? '';
    }

    if (!owner) {
      setError(
        'GitHub Owner / Username is required. Verify your PAT or enter your GitHub username.'
      );
      return;
    }
    if (!repo) {
      setError(
        createNewPrivate
          ? 'New Private Repository Name is required.'
          : 'Select a private repository or enter both owner and repository name.'
      );
      return;
    }
    if (setupState?.needsAdminPassword && adminPassword.length < 10) {
      setError('Admin password must be at least 10 characters long.');
      return;
    }

    setBusy(true);
    try {
      const res = await adminFetch<{
        ok: boolean;
        csrfToken?: string;
        hydrated: {
          initializedFresh: boolean;
          repository: string;
          branch: string;
          schemaCount: number;
        };
      }>('/admin/setup', {
        method: 'POST',
        body: {
          ...(!setupState?.hasEnvPat && patInput.trim() ? { pat: patInput.trim() } : {}),
          owner,
          repo,
          ...(branch.trim() ? { branch: branch.trim() } : {}),
          createPrivateRepo: createNewPrivate,
          ...(setupState?.needsAdminPassword ? { adminUsername, adminPassword } : {}),
        },
      });

      if (res.csrfToken) {
        setCsrfToken(res.csrfToken);
      }

      setStatusMessage(
        res.hydrated.initializedFresh
          ? `Initialized fresh .gitdb/ control plane inside private repository ${res.hydrated.repository} (${res.hydrated.branch}).`
          : `Hydrated existing .gitdb/ configuration (${res.hydrated.schemaCount} schemas) from ${res.hydrated.repository}.`
      );
      await refreshSession();
      onComplete();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Setup failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h2>First-Run Setup Wizard</h2>
      <p style={{ color: 'var(--text-muted)' }}>
        Connect a <strong>private</strong> GitHub repository so GitDB can persist schemas, settings,
        and encrypted auth state across ephemeral container restarts.
      </p>

      {error && <div className="banner banner-err">{error}</div>}
      {statusMessage && <div className="banner banner-ok">{statusMessage}</div>}

      <div className="card">
        <h3>Step 1: GitHub Personal Access Token</h3>
        {setupState?.hasEnvPat ? (
          <div className="banner banner-ok">
            Using <span className="mono">GITDB_GITHUB_PAT</span> from server environment (
            <span className="mono">{setupState.maskedPat}</span>).
          </div>
        ) : (
          <div>
            <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>
              Provide a fine-grained PAT with Read &amp; Write <strong>Contents</strong> (and
              optional Administration if creating a new private repo), or a Classic PAT with{' '}
              <span className="mono">repo</span> scope.
            </p>
            <label htmlFor="patInput">GitHub Personal Access Token</label>
            <input
              id="patInput"
              type="password"
              value={patInput}
              onChange={(e) => setPatInput(e.target.value)}
              placeholder={
                setupState?.hasPat && setupState.maskedPat
                  ? `Stored (${setupState.maskedPat}) — paste new token to replace`
                  : 'github_pat_... or ghp_...'
              }
            />
          </div>
        )}
        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || (!setupState?.hasPat && !patInput.trim())}
            onClick={() => void handleVerifyPat()}
          >
            {busy ? 'Checking...' : patVerified ? 'Re-verify & Refresh Repositories' : 'Verify PAT'}
          </button>
          {verifiedLogin && (
            <span style={{ marginLeft: 12 }} className="badge badge-ok">
              Authenticated as {verifiedLogin}
            </span>
          )}
        </div>
      </div>

      <div className="card">
        <h3>Step 2: Select Private Storage Repository</h3>
        <div className="row" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={`btn ${!createNewPrivate ? 'btn-primary' : ''}`}
            onClick={() => setCreateNewPrivate(false)}
          >
            Use Existing Private Repository
          </button>
          <button
            type="button"
            className={`btn ${createNewPrivate ? 'btn-primary' : ''}`}
            onClick={switchToCreateNewMode}
          >
            Create New Private Repository
          </button>
        </div>

        {!createNewPrivate ? (
          <div>
            <label htmlFor="repoSelect">
              Accessible Repositories (Public repositories blocked)
            </label>
            <select
              id="repoSelect"
              value={selectedFullName}
              onChange={(e) => {
                const full = e.target.value;
                setSelectedFullName(full);
                setCustomOwner('');
                setCustomRepo('');
                const found = repos.find((r) => r.fullName === full);
                if (found) setBranch(found.defaultBranch);
              }}
            >
              <option value="">-- Select a private repository --</option>
              {repos.map((r) => (
                <option
                  key={r.fullName}
                  value={r.fullName}
                  disabled={!r.private || !r.permissions.push}
                >
                  {r.fullName} — {r.private ? 'Private' : 'Public (Disabled)'}{' '}
                  {!r.permissions.push ? '(Read-Only)' : ''}
                </option>
              ))}
            </select>
            <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Or enter owner/repo manually if hidden from listing:
            </p>
            <div className="grid-2">
              <input
                type="text"
                placeholder="GitHub username or org"
                value={customOwner}
                onChange={(e) => {
                  setSelectedFullName('');
                  setCustomOwner(e.target.value);
                }}
              />
              <input
                type="text"
                placeholder="e.g. gitdb-data"
                value={customRepo}
                onChange={(e) => {
                  setSelectedFullName('');
                  setCustomRepo(e.target.value);
                }}
              />
            </div>
          </div>
        ) : (
          <div className="grid-2">
            <div>
              <label htmlFor="newOwner">GitHub Owner / Username</label>
              <input
                id="newOwner"
                type="text"
                placeholder="GitHub username or organization"
                value={customOwner}
                onChange={(e) => setCustomOwner(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="newRepo">New Private Repository Name</label>
              <input
                id="newRepo"
                type="text"
                placeholder="e.g. gitdb-data"
                value={customRepo}
                onChange={(e) => setCustomRepo(e.target.value)}
              />
            </div>
          </div>
        )}

        <label htmlFor="branchInput">Target Branch (optional)</label>
        <input
          id="branchInput"
          type="text"
          placeholder="Leave blank for repository default branch"
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
        />
      </div>

      {setupState?.needsAdminPassword && (
        <div className="card">
          <h3>Step 3: Create Persistent Admin Account</h3>
          <div className="grid-2">
            <div>
              <label htmlFor="setupAdminUser">Admin Username</label>
              <input
                id="setupAdminUser"
                type="text"
                value={adminUsername}
                onChange={(e) => setAdminUsername(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="setupAdminPass">Admin Password (min 10 chars)</label>
              <input
                id="setupAdminPass"
                type="password"
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
              />
            </div>
          </div>
        </div>
      )}

      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={() => void handleCompleteSetup()}
      >
        {busy ? 'Hydrating Repository...' : 'Connect & Hydrate Repository'}
      </button>
    </div>
  );
}
