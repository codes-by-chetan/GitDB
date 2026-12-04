import { useEffect, useState } from 'react';
import { AdminApiError, adminFetch } from '../api/client.js';
import { IconGitBranch, IconRefresh } from '../components/Icons.js';
import { LoadingSpinner, SkeletonCards } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';

interface ConnectionInfo {
  hasEnvPat: boolean;
  hasPat: boolean;
  maskedPat: string | null;
  patSource: string;
  owner: string | null;
  repo: string | null;
  branch: string | null;
  privateRepo: boolean | null;
  lifecycleState: string;
}

export function GitHubConnectionPage() {
  const {
    data: info,
    loading,
    refreshing,
    error: loadError,
    reload,
  } = useAsyncResource<ConnectionInfo>(
    (signal) => adminFetch<ConnectionInfo>('/admin/github/connection', { signal }),
    'github-connection',
    { fallbackError: 'Failed to load GitHub connection info.', clearOnScopeChange: false }
  );

  const [newPat, setNewPat] = useState('');
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!info) return;
    setOwner(info.owner ?? '');
    setRepo(info.repo ?? '');
    setBranch(info.branch ?? '');
  }, [info]);

  const handleReconnect = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await adminFetch('/admin/github/connection', {
        method: 'PUT',
        body: {
          ...(!info?.hasEnvPat && newPat.trim() ? { pat: newPat.trim() } : {}),
          owner,
          repo,
          branch,
        },
      });
      setNewPat('');
      setMessage('GitHub repository connection updated and re-hydrated.');
      await reload({ clearStale: false });
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to update GitHub connection.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">GitHub Connection &amp; Credentials</h2>
          <p className="page-desc">
            Inspect the active private GitHub repository binding, token source, or re-point storage.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={loading || refreshing}
          onClick={() => void reload({ clearStale: false })}
        >
          {loading || refreshing ? (
            <>
              <LoadingSpinner size="sm" />
              <span>Refreshing…</span>
            </>
          ) : (
            <>
              <IconRefresh size={14} />
              <span>Refresh</span>
            </>
          )}
        </button>
      </div>

      {(error ?? loadError) && <div className="banner banner-err">{error ?? loadError}</div>}
      {message && <div className="banner banner-ok">{message}</div>}

      {loading && !info ? (
        <SkeletonCards count={2} columns={2} />
      ) : (
        <div className="grid-2">
          <div className="card">
            <div className="card-header">
              <h3 style={{ margin: 0 }}>Active Repository Binding</h3>
              <span className={`badge ${info?.privateRepo ? 'badge-ok' : 'badge-warn'}`}>
                {info?.privateRepo ? 'Private Verified' : 'Unverified'}
              </span>
            </div>
            <table>
              <tbody>
                <tr>
                  <th>Repository</th>
                  <td className="mono">
                    {info?.owner && info?.repo ? `${info.owner}/${info.repo}` : 'None'}
                  </td>
                </tr>
                <tr>
                  <th>Branch</th>
                  <td className="mono">{info?.branch ?? '—'}</td>
                </tr>
                <tr>
                  <th>Lifecycle State</th>
                  <td className="mono">{info?.lifecycleState ?? '—'}</td>
                </tr>
                <tr>
                  <th>PAT Source</th>
                  <td className="mono">{info?.patSource ?? 'none'}</td>
                </tr>
                <tr>
                  <th>Masked Token</th>
                  <td className="mono">{info?.maskedPat ?? 'not set'}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="card">
            <h3>Update PAT or Target Repository</h3>
            {!info?.hasEnvPat ? (
              <>
                <label htmlFor="connPat">Replace GitHub PAT (optional)</label>
                <input
                  id="connPat"
                  type="password"
                  placeholder="Leave blank to retain current token"
                  value={newPat}
                  onChange={(e) => setNewPat(e.target.value)}
                />
              </>
            ) : (
              <div className="banner banner-warn">
                PAT is locked by server <span className="mono">GITDB_GITHUB_PAT</span> environment
                variable.
              </div>
            )}
            <div className="grid-2">
              <div>
                <label htmlFor="connOwner">Owner</label>
                <input id="connOwner" value={owner} onChange={(e) => setOwner(e.target.value)} />
              </div>
              <div>
                <label htmlFor="connRepo">Repository</label>
                <input id="connRepo" value={repo} onChange={(e) => setRepo(e.target.value)} />
              </div>
            </div>
            <label htmlFor="connBranch">Branch</label>
            <input id="connBranch" value={branch} onChange={(e) => setBranch(e.target.value)} />
            <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void handleReconnect()}
              >
                {busy ? (
                  <>
                    <LoadingSpinner size="sm" />
                    <span>Re-hydrating…</span>
                  </>
                ) : (
                  <>
                    <IconGitBranch size={14} />
                    <span>Save &amp; Re-Hydrate</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
