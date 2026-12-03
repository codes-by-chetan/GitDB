import { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminFetch } from '../api/client.js';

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
  const [info, setInfo] = useState<ConnectionInfo | null>(null);
  const [newPat, setNewPat] = useState('');
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await adminFetch<ConnectionInfo>('/admin/github/connection');
    setInfo(res);
    setOwner(res.owner ?? '');
    setRepo(res.repo ?? '');
    setBranch(res.branch ?? '');
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleReconnect = async (): Promise<void> => {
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
      await load();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to update GitHub connection.');
    }
  };

  return (
    <div>
      <h2>GitHub Connection</h2>
      {error && <div className="banner banner-err">{error}</div>}
      {message && <div className="banner banner-ok">{message}</div>}

      <div className="card">
        <h3>Active Binding</h3>
        <table>
          <tbody>
            <tr>
              <th>Repository</th>
              <td className="mono">
                {info?.owner && info?.repo ? `${info.owner}/${info.repo}` : 'None'}
              </td>
            </tr>
            <tr>
              <th>Visibility</th>
              <td>
                <span className={`badge ${info?.privateRepo ? 'badge-ok' : 'badge-warn'}`}>
                  {info?.privateRepo ? 'Private Verified' : 'Unverified'}
                </span>
              </td>
            </tr>
            <tr>
              <th>Branch</th>
              <td className="mono">{info?.branch ?? '—'}</td>
            </tr>
            <tr>
              <th>Token Source</th>
              <td className="mono">
                {info?.patSource ?? 'none'} ({info?.maskedPat ?? 'not set'})
              </td>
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
              placeholder="Leave blank to keep current PAT"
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
        <div style={{ marginTop: 14 }}>
          <button type="button" className="btn btn-primary" onClick={() => void handleReconnect()}>
            Save &amp; Re-Hydrate
          </button>
        </div>
      </div>
    </div>
  );
}
