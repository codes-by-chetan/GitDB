import { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminFetch } from '../api/client.js';

interface LocalGitSyncStatus {
  syncState: 'idle' | 'fetching' | 'pushing' | 'conflicted' | 'degraded';
  localHeadSha?: string;
  remoteHeadSha?: string;
  pendingCommits: number;
  lastSuccessfulFetchAt?: string;
  lastSuccessfulPushAt?: string;
  lastError?: string;
  diskFreeBytes?: number;
  syncErrorsTotal: number;
  finalSyncSuccess?: boolean;
}

interface RemoteTrackerStats {
  observedCommitSha?: string;
  observedRootTreeSha?: string;
  lastSyncAt?: string;
  lastSyncError?: string;
  index: { entries: number; bytes: number; maxBytes: number };
}

interface SyncStatusResponse {
  activeMode: 'github-api' | 'local-git';
  localGit: LocalGitSyncStatus | null;
  remoteTracker: RemoteTrackerStats | null;
}

interface RemoteReconcileResponse {
  changed: boolean;
  commitSha?: string;
  treeRequests?: number;
  skipped?: boolean;
}

function formatMiB(bytes?: number): string {
  if (bytes === undefined) {
    return '—';
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function SyncPage() {
  const [status, setStatus] = useState<SyncStatusResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await adminFetch<SyncStatusResponse>('/admin/sync/status');
    setStatus(res);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleFetch = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setResultMsg(null);
    try {
      const res = await adminFetch<LocalGitSyncStatus>('/admin/sync/fetch', { method: 'POST' });
      setResultMsg(
        `Fetch finished (state: ${res.syncState}, local HEAD: ${res.localHeadSha?.slice(0, 10) ?? '—'}).`
      );
      await load();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Fetch failed.');
    } finally {
      setBusy(false);
    }
  };

  const handlePush = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setResultMsg(null);
    try {
      const res = await adminFetch<LocalGitSyncStatus>('/admin/sync/push', { method: 'POST' });
      setResultMsg(
        `Push finished (state: ${res.syncState}, pending: ${res.pendingCommits}, remote HEAD: ${res.remoteHeadSha?.slice(0, 10) ?? '—'}).`
      );
      await load();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Push failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleReconcile = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setResultMsg(null);
    try {
      const res = await adminFetch<RemoteReconcileResponse | LocalGitSyncStatus>(
        '/admin/sync/reconcile',
        { method: 'POST' }
      );
      if ('syncState' in res) {
        setResultMsg(
          `Reconciled local clone (state: ${res.syncState}, head: ${res.localHeadSha?.slice(0, 10) ?? '—'}).`
        );
      } else if (res.skipped) {
        setResultMsg('Remote tracker is not active.');
      } else {
        const sha = res.commitSha?.slice(0, 10) ?? '—';
        setResultMsg(
          res.changed
            ? `Reconciled remote commit ${sha} (${res.treeRequests ?? 0} tree requests).`
            : `Remote HEAD unchanged (${sha}, 0 tree requests).`
        );
      }
      await load();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Sync reconcile failed.');
    } finally {
      setBusy(false);
    }
  };

  const isLocalGit = status?.activeMode === 'local-git';
  const localGit = status?.localGit;
  const tracker = status?.remoteTracker;

  return (
    <div>
      <div
        className="row"
        style={{ justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}
      >
        <h2 style={{ margin: 0 }}>Sync Manager</h2>
        <div className="row" style={{ gap: 8 }}>
          {isLocalGit ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void handleFetch()}
              >
                Fetch &amp; Reconcile
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void handlePush()}
              >
                Push Pending Commits
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void handleReconcile()}
            >
              Reconcile With GitHub Now
            </button>
          )}
        </div>
      </div>

      {error && <div className="banner banner-err">{error}</div>}
      {resultMsg && <div className="banner banner-ok">{resultMsg}</div>}
      {localGit?.syncState === 'conflicted' && (
        <div className="banner banner-warn">
          Local clone diverged from remote origin. Automatic force-push is disabled; inspect the
          branches and reconcile manually.
        </div>
      )}

      {isLocalGit && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h3>Local-Git Synchronization</h3>
          <table>
            <tbody>
              <tr>
                <th>Sync State</th>
                <td>
                  <span className="badge badge-ok">{localGit?.syncState ?? 'idle'}</span>
                </td>
              </tr>
              <tr>
                <th>Local HEAD SHA</th>
                <td className="mono">{localGit?.localHeadSha ?? '—'}</td>
              </tr>
              <tr>
                <th>Remote HEAD SHA</th>
                <td className="mono">{localGit?.remoteHeadSha ?? '—'}</td>
              </tr>
              <tr>
                <th>Pending Commits Ahead</th>
                <td>{localGit?.pendingCommits ?? 0}</td>
              </tr>
              <tr>
                <th>Workspace Disk Free</th>
                <td>{formatMiB(localGit?.diskFreeBytes)}</td>
              </tr>
              <tr>
                <th>Last Successful Fetch</th>
                <td>{localGit?.lastSuccessfulFetchAt ?? '—'}</td>
              </tr>
              <tr>
                <th>Last Successful Push</th>
                <td>{localGit?.lastSuccessfulPushAt ?? '—'}</td>
              </tr>
              <tr>
                <th>Sync Errors Total</th>
                <td>{localGit?.syncErrorsTotal ?? 0}</td>
              </tr>
              <tr>
                <th>Last Error</th>
                <td className="mono">{localGit?.lastError ?? 'None'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      <div className="card">
        <h3>Remote State Tracker (GitHub API / Metadata Index)</h3>
        <table>
          <tbody>
            <tr>
              <th>Active Storage Mode</th>
              <td className="mono">{status?.activeMode ?? 'github-api'}</td>
            </tr>
            <tr>
              <th>Observed Commit SHA</th>
              <td className="mono">{tracker?.observedCommitSha ?? 'Not synced yet'}</td>
            </tr>
            <tr>
              <th>Tracked Tree/Blob Entries</th>
              <td>
                {tracker?.index.entries ?? 0} entries (
                {Math.round((tracker?.index.bytes ?? 0) / 1024)} KB /{' '}
                {Math.round((tracker?.index.maxBytes ?? 0) / 1024)} KB)
              </td>
            </tr>
            <tr>
              <th>Last Sync</th>
              <td>{tracker?.lastSyncAt ?? '—'}</td>
            </tr>
            <tr>
              <th>Last Error</th>
              <td className="mono">{tracker?.lastSyncError ?? 'None'}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
