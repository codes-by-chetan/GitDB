import { useState } from 'react';
import { AdminApiError, adminFetch } from '../api/client.js';
import { IconGitBranch, IconRefresh } from '../components/Icons.js';
import { LoadingSpinner, SkeletonCards } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';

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
  const {
    data: status,
    loading,
    refreshing,
    error: loadError,
    reload,
  } = useAsyncResource<SyncStatusResponse>(
    (signal) => adminFetch<SyncStatusResponse>('/admin/sync/status', { signal }),
    'sync',
    { fallbackError: 'Failed to load sync status.', clearOnScopeChange: false }
  );

  const [busy, setBusy] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFetch = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setResultMsg(null);
    try {
      const res = await adminFetch<LocalGitSyncStatus>('/admin/sync/fetch', { method: 'POST' });
      setResultMsg(
        `Fetch finished (state: ${res.syncState}, local HEAD: ${res.localHeadSha?.slice(0, 10) ?? '—'}).`
      );
      await reload({ clearStale: false });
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
      await reload({ clearStale: false });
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
      await reload({ clearStale: false });
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Sync reconcile failed.');
    } finally {
      setBusy(false);
    }
  };

  const isLocalGit = status?.activeMode === 'local-git';
  const localGit = status?.localGit;
  const tracker = status?.remoteTracker;
  const indexMaxBytes = tracker?.index.maxBytes ?? 0;
  const indexBytes = tracker?.index.bytes ?? 0;
  const indexPct =
    indexMaxBytes > 0 ? Math.min(100, Math.round((indexBytes / indexMaxBytes) * 100)) : 0;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Sync &amp; Change Reconciliation</h2>
          <p className="page-desc">
            Track remote HEAD commits, fast-forward peer changes safely without blind auto-merges,
            and inspect bounded metadata index pressure.
          </p>
        </div>

        <div className="row">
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
          {isLocalGit ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void handleFetch()}
              >
                {busy ? (
                  <>
                    <LoadingSpinner size="sm" />
                    <span>Syncing…</span>
                  </>
                ) : (
                  'Fetch & Reconcile'
                )}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void handlePush()}
              >
                {busy ? (
                  <>
                    <LoadingSpinner size="sm" />
                    <span>Pushing…</span>
                  </>
                ) : (
                  'Push Pending Commits'
                )}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void handleReconcile()}
            >
              {busy ? (
                <>
                  <LoadingSpinner size="sm" />
                  <span>Reconciling…</span>
                </>
              ) : (
                <>
                  <IconGitBranch size={14} />
                  <span>Reconcile With GitHub Now</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {(error ?? loadError) && <div className="banner banner-err">{error ?? loadError}</div>}
      {resultMsg && <div className="banner banner-ok">{resultMsg}</div>}
      {loading && !status ? <SkeletonCards count={2} columns={2} /> : null}
      {localGit?.syncState === 'conflicted' && (
        <div className="banner banner-warn">
          Local clone history diverged from origin. Automatic <span className="mono">--force</span>{' '}
          is disabled; inspect local vs remote commits and reconcile manually.
        </div>
      )}

      {isLocalGit && (
        <div className="card">
          <div className="card-header">
            <h3 style={{ margin: 0 }}>Local-Git Clone Sync Pipeline</h3>
            <span
              className={`badge ${localGit?.syncState === 'conflicted' || localGit?.syncState === 'degraded' ? 'badge-err' : 'badge-ok'}`}
            >
              {localGit?.syncState ?? 'idle'}
            </span>
          </div>
          <table>
            <tbody>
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
                <td className="mono">{localGit?.pendingCommits ?? 0}</td>
              </tr>
              <tr>
                <th>Workspace Disk Free</th>
                <td className="mono">{formatMiB(localGit?.diskFreeBytes)}</td>
              </tr>
              <tr>
                <th>Last Successful Fetch</th>
                <td className="mono">{localGit?.lastSuccessfulFetchAt ?? '—'}</td>
              </tr>
              <tr>
                <th>Last Successful Push</th>
                <td className="mono">{localGit?.lastSuccessfulPushAt ?? '—'}</td>
              </tr>
              <tr>
                <th>Sync Errors Observed</th>
                <td className="mono">{localGit?.syncErrorsTotal ?? 0}</td>
              </tr>
              <tr>
                <th>Last Sync Error</th>
                <td className="mono">{localGit?.lastError ?? 'None'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {status && (
        <div className="card">
          <div className="card-header">
            <h3 style={{ margin: 0 }}>Hierarchical Remote Tracker &amp; Metadata Index</h3>
            <span className="badge badge-accent">{status?.activeMode ?? 'github-api'}</span>
          </div>

          <div style={{ marginBottom: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <span className="stat-label">BoundedMetadataIndex Occupancy</span>
              <span className="mono">
                {Math.round(indexBytes / 1024)} / {Math.round(indexMaxBytes / 1024)} KB ({indexPct}
                %)
              </span>
            </div>
            <div className="meter-track">
              <div className="meter-fill info" style={{ width: `${indexPct}%` }} />
            </div>
          </div>

          <table>
            <tbody>
              <tr>
                <th>Observed Commit SHA</th>
                <td className="mono">{tracker?.observedCommitSha ?? 'Not synced yet'}</td>
              </tr>
              <tr>
                <th>Observed Root Tree SHA</th>
                <td className="mono">{tracker?.observedRootTreeSha ?? '—'}</td>
              </tr>
              <tr>
                <th>Tracked Tree / Blob SHAs</th>
                <td className="mono">{tracker?.index.entries ?? 0} entries</td>
              </tr>
              <tr>
                <th>Last Sync Timestamp</th>
                <td className="mono">{tracker?.lastSyncAt ?? '—'}</td>
              </tr>
              <tr>
                <th>Last Tracker Error</th>
                <td className="mono">{tracker?.lastSyncError ?? 'None'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
