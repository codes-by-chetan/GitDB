import { useCallback, useEffect, useState } from 'react';
import {
  AdminApiError,
  adminFetch,
  setCsrfToken,
  type RepositorySummaryDto,
} from '../api/client.js';
import { IconCheck, IconGitBranch, IconWand } from '../components/Icons.js';
import { LoadingSpinner } from '../components/Loading.js';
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
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadRepos = useCallback(async (): Promise<void> => {
    setLoadingRepos(true);
    try {
      const res = await adminFetch<{ repositories: RepositorySummaryDto[] }>(
        '/admin/github/repositories'
      );
      setRepos(res.repositories);
      const firstPrivate = res.repositories.find((r) => r.private && r.permissions.push);
      if (firstPrivate) {
        setSelectedFullName((prev) => prev || firstPrivate.fullName);
        setBranch((prev) => prev || firstPrivate.defaultBranch);
      }
    } finally {
      setLoadingRepos(false);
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
        // Keep manual verification button active if cached PAT fails validation.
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

  const repoReady = createNewPrivate
    ? Boolean((customOwner.trim() || verifiedLogin) && customRepo.trim())
    : Boolean(selectedFullName || (customOwner.trim() && customRepo.trim()));

  return (
    <div style={{ maxWidth: 900 }}>
      <div className="page-header">
        <div>
          <h2 className="page-title">First-Run Provisioning Wizard</h2>
          <p className="page-desc">
            Bind GitDB to a <strong>private</strong> GitHub repository so schemas, settings, API
            keys, and encrypted secrets survive stateless container restarts.
          </p>
        </div>
      </div>

      {error && <div className="banner banner-err">{error}</div>}
      {statusMessage && <div className="banner banner-ok">{statusMessage}</div>}

      {/* Step 01 */}
      <div className="card">
        <div className="wizard-step">
          <div className={`wizard-num ${patVerified ? 'done' : ''}`}>
            {patVerified ? <IconCheck size={16} /> : '01'}
          </div>
          <div>
            <div className="card-header" style={{ marginBottom: 8 }}>
              <h3 style={{ margin: 0 }}>GitHub Personal Access Token</h3>
              {verifiedLogin && (
                <span className="badge badge-ok">Authenticated as {verifiedLogin}</span>
              )}
            </div>

            {setupState?.hasEnvPat ? (
              <div className="banner banner-ok">
                Using <span className="mono">GITDB_GITHUB_PAT</span> from server environment (
                <span className="mono">{setupState.maskedPat}</span>).
              </div>
            ) : (
              <div>
                <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 0 }}>
                  Fine-grained PAT requires Read &amp; Write <strong>Contents</strong> (plus{' '}
                  <strong>Administration</strong> if creating a new repo), or use a Classic PAT with{' '}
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

            <div className="row" style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || (!setupState?.hasPat && !patInput.trim())}
                onClick={() => void handleVerifyPat()}
              >
                {busy ? (
                  <>
                    <LoadingSpinner size="sm" />
                    <span>Verifying…</span>
                  </>
                ) : (
                  <>
                    <IconGitBranch size={14} />
                    <span>{patVerified ? 'Re-verify & Refresh Repositories' : 'Verify Token'}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Step 02 */}
      <div className="card">
        <div className="wizard-step">
          <div className={`wizard-num ${repoReady ? 'done' : ''}`}>
            {repoReady ? <IconCheck size={16} /> : '02'}
          </div>
          <div>
            <h3 style={{ marginTop: 0, marginBottom: 12 }}>Select Private Storage Repository</h3>
            <div className="grid-2" style={{ marginBottom: 14 }}>
              <button
                type="button"
                className={`option-card ${!createNewPrivate ? 'active' : ''}`}
                onClick={() => setCreateNewPrivate(false)}
              >
                <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>
                  Use Existing Private Repository
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Connect to a pre-created private repo or re-hydrate an existing{' '}
                  <span className="mono">.gitdb/</span> store.
                </div>
              </button>
              <button
                type="button"
                className={`option-card ${createNewPrivate ? 'active' : ''}`}
                onClick={switchToCreateNewMode}
              >
                <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>
                  Create New Private Repository
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Automatically provision a new private repository and initialize{' '}
                  <span className="mono">.gitdb/</span>.
                </div>
              </button>
            </div>

            {!createNewPrivate ? (
              <div>
                <label htmlFor="repoSelect">
                  Accessible Repositories (Public repositories are blocked for security)
                </label>
                {loadingRepos ? (
                  <div style={{ padding: '10px 0' }}>
                    <LoadingSpinner size="sm" label="Loading accessible repositories..." />
                  </div>
                ) : (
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
                )}
                <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
                  Or specify owner/repository manually:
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
        </div>
      </div>

      {/* Step 03 */}
      {setupState?.needsAdminPassword && (
        <div className="card">
          <div className="wizard-step">
            <div className={`wizard-num ${adminPassword.length >= 10 ? 'done' : ''}`}>
              {adminPassword.length >= 10 ? <IconCheck size={16} /> : '03'}
            </div>
            <div>
              <h3 style={{ marginTop: 0, marginBottom: 4 }}>Create Persistent Admin Account</h3>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 0 }}>
                Hashed with scrypt and stored securely inside{' '}
                <span className="mono">.gitdb/auth.json</span>.
              </p>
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
          </div>
        </div>
      )}

      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="btn btn-primary"
          style={{ padding: '10px 20px', fontSize: 13.5 }}
          disabled={busy}
          onClick={() => void handleCompleteSetup()}
        >
          {busy ? (
            <>
              <LoadingSpinner size="sm" />
              <span>Hydrating Repository…</span>
            </>
          ) : (
            <>
              <IconWand size={15} />
              <span>Connect &amp; Hydrate Repository</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
