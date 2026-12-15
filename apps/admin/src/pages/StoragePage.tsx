import { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminFetch } from '../api/client.js';
import { IconCheck, IconGitBranch, IconHardDrive, IconRefresh } from '../components/Icons.js';
import { LoadingSpinner, SkeletonCards } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';

interface PreflightCheck {
  ok: boolean;
  summary: string;
}

type PreflightCheckKey =
  | 'gitCli'
  | 'repositoryAccess'
  | 'branchState'
  | 'diskWritable'
  | 'diskCapacity'
  | 'memoryHeadroom'
  | 'activeWrites';

interface LocalGitPreflightReport {
  eligible: boolean;
  targetMode: 'local-git';
  ephemeralWarning?: string;
  estimatedRepoBytes: number;
  requiredDiskBytes: number;
  freeDiskBytes: number;
  sampledAt: string;
  checks: Record<PreflightCheckKey, PreflightCheck>;
}

interface StorageTransitionJob {
  jobId: string;
  action: 'activate' | 'deactivate';
  state: string;
  status: 'running' | 'succeeded' | 'failed';
  progress: number;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

interface StorageStatusDto {
  activeMode: 'github-api' | 'local-git';
  desiredMode: 'github-api' | 'local-git';
  state: string;
  localGitAvailable: boolean;
  activeCloneDir: string | null;
  activeJob: StorageTransitionJob | null;
  repository: string | null;
  branch: string | null;
}

const PREFLIGHT_LABELS: Array<{ key: PreflightCheckKey; label: string }> = [
  { key: 'gitCli', label: 'Git CLI Binary' },
  { key: 'repositoryAccess', label: 'GitHub Repository Access' },
  { key: 'branchState', label: 'Target Branch State' },
  { key: 'diskWritable', label: 'Workspace Disk Writable' },
  { key: 'diskCapacity', label: 'Disk Capacity Envelope' },
  { key: 'memoryHeadroom', label: 'Available Memory Headroom' },
  { key: 'activeWrites', label: 'Commit Coordinator Idle' },
];

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function StoragePage() {
  const {
    data: status,
    loading,
    refreshing,
    error: loadError,
    reload,
  } = useAsyncResource<StorageStatusDto>(
    (signal) => adminFetch<StorageStatusDto>('/admin/storage/status', { signal }),
    'storage',
    { fallbackError: 'Failed to load storage status.', clearOnScopeChange: false }
  );

  const [preflight, setPreflight] = useState<LocalGitPreflightReport | null>(null);
  const [job, setJob] = useState<StorageTransitionJob | null>(null);
  const [removeWorkspace, setRemoveWorkspace] = useState(false);
  const [busyAction, setBusyAction] = useState<'preflight' | 'activate' | 'deactivate' | null>(
    null
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status?.activeJob) {
      setJob(status.activeJob);
    }
  }, [status]);

  const loadStatus = useCallback(async () => {
    await reload({ clearStale: false });
  }, [reload]);

  useEffect(() => {
    if (!job || job.status !== 'running') {
      return;
    }
    const jobId = job.jobId;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const latest = await adminFetch<StorageTransitionJob>(
            `/admin/storage/jobs/${encodeURIComponent(jobId)}`
          );
          setJob(latest);
          if (latest.status !== 'running') {
            await loadStatus();
            if (latest.status === 'succeeded') {
              setNotice(`Storage transition "${latest.action}" completed (${latest.state}).`);
            } else {
              setError(latest.error ?? `Storage job "${latest.action}" failed.`);
            }
          }
        } catch (err) {
          setError(err instanceof AdminApiError ? err.message : 'Failed to poll storage job.');
        }
      })();
    }, 500);

    return () => {
      window.clearInterval(timer);
    };
  }, [job, loadStatus]);

  const handlePreflight = async (): Promise<void> => {
    setBusyAction('preflight');
    setError(null);
    setNotice(null);
    try {
      const report = await adminFetch<LocalGitPreflightReport>(
        '/admin/storage/local-git/preflight',
        { method: 'POST' }
      );
      setPreflight(report);
      setNotice(
        report.eligible
          ? 'Local-git preflight passed all 7 readiness checks.'
          : 'Local-git preflight detected blocking checks.'
      );
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Preflight failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleActivate = async (): Promise<void> => {
    setBusyAction('activate');
    setError(null);
    setNotice(null);
    try {
      const started = await adminFetch<StorageTransitionJob>('/admin/storage/local-git/activate', {
        method: 'POST',
      });
      setJob(started);
      setNotice(`Started local-git activation job ${started.jobId}.`);
      await loadStatus();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Activation request failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeactivate = async (): Promise<void> => {
    setBusyAction('deactivate');
    setError(null);
    setNotice(null);
    try {
      const started = await adminFetch<StorageTransitionJob>(
        '/admin/storage/local-git/deactivate',
        {
          method: 'POST',
          body: { removeCloneWorkspace: removeWorkspace },
        }
      );
      setJob(started);
      setNotice(`Started fallback job ${started.jobId} back to github-api.`);
      await loadStatus();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Deactivation request failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const busy = busyAction !== null;
  const jobRunning = job?.status === 'running';
  const isLocalGit = status?.activeMode === 'local-git';

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Storage Engine Architecture</h2>
          <p className="page-desc">
            Switch safely between zero-disk GitHub REST API persistence and an opt-in local Git
            working clone with TOCTOU preflight checks.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={loading || refreshing}
          onClick={() => void loadStatus()}
        >
          {loading || refreshing ? (
            <>
              <LoadingSpinner size="sm" />
              <span>Refreshing…</span>
            </>
          ) : (
            <>
              <IconRefresh size={14} />
              <span>Refresh Status</span>
            </>
          )}
        </button>
      </div>

      {(error ?? loadError) && <div className="banner banner-err">{error ?? loadError}</div>}
      {notice && <div className="banner banner-ok">{notice}</div>}
      {preflight?.ephemeralWarning && (
        <div className="banner banner-warn">{preflight.ephemeralWarning}</div>
      )}

      {loading && !status ? (
        <SkeletonCards count={2} columns={2} />
      ) : (
        <>
          <div className="grid-2" style={{ marginBottom: 16 }}>
            <div
              className={`option-card ${!isLocalGit ? 'active' : ''}`}
              style={{ cursor: 'default' }}
            >
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <div className="row" style={{ gap: 8 }}>
                  <IconGitBranch size={16} />
                  <strong>github-api</strong>
                </div>
                <span className={`badge ${!isLocalGit ? 'badge-ok' : 'badge-neutral'}`}>
                  {!isLocalGit ? 'Active Default' : 'Standby'}
                </span>
              </div>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: '0 0 12px' }}>
                Reads and remote-confirmed commits operate directly via GitHub REST/Trees API. Zero
                local disk clone footprint.
              </p>
              {isLocalGit && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy || jobRunning}
                  onClick={() => void handleDeactivate()}
                >
                  {busyAction === 'deactivate' ? (
                    <>
                      <LoadingSpinner size="sm" />
                      <span>Deactivating…</span>
                    </>
                  ) : (
                    'Fallback to GitHub API'
                  )}
                </button>
              )}
            </div>

            <div
              className={`option-card ${isLocalGit ? 'active' : ''}`}
              style={{ cursor: 'default' }}
            >
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <div className="row" style={{ gap: 8 }}>
                  <IconHardDrive size={16} />
                  <strong>local-git</strong>
                </div>
                <span className={`badge ${isLocalGit ? 'badge-ok' : 'badge-info'}`}>
                  {isLocalGit ? 'Active Clone' : 'Opt-In Mode'}
                </span>
              </div>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: '0 0 12px' }}>
                Maintains a hardened local Git clone synced with origin (<code>--force</code>{' '}
                disabled) for fast local document &amp; tree reads.
              </p>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy || jobRunning}
                  onClick={() => void handlePreflight()}
                >
                  {busyAction === 'preflight' ? (
                    <>
                      <LoadingSpinner size="sm" />
                      <span>Checking…</span>
                    </>
                  ) : (
                    'Run Preflight'
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy || jobRunning || isLocalGit}
                  onClick={() => void handleActivate()}
                >
                  {busyAction === 'activate' && !isLocalGit ? (
                    <>
                      <LoadingSpinner size="sm" />
                      <span>Activating…</span>
                    </>
                  ) : (
                    'Activate Local-Git'
                  )}
                </button>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h3 style={{ margin: 0 }}>Runtime Mode Telemetry</h3>
              <span className="badge badge-accent">{status?.state ?? 'api-ready'}</span>
            </div>
            <table>
              <tbody>
                <tr>
                  <th>Active Storage Mode</th>
                  <td className="mono">{status?.activeMode ?? 'github-api'}</td>
                </tr>
                <tr>
                  <th>Desired Mode (Persisted)</th>
                  <td className="mono">{status?.desiredMode ?? 'github-api'}</td>
                </tr>
                <tr>
                  <th>Repository / Branch</th>
                  <td className="mono">
                    {status?.repository ?? '—'} @ {status?.branch ?? '—'}
                  </td>
                </tr>
                <tr>
                  <th>Clone Workspace Path</th>
                  <td className="mono">{status?.activeCloneDir ?? 'None (stateless API mode)'}</td>
                </tr>
              </tbody>
            </table>

            {isLocalGit && (
              <label
                style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginTop: 14 }}
              >
                <input
                  style={{ width: 'auto' }}
                  type="checkbox"
                  checked={removeWorkspace}
                  onChange={(e) => setRemoveWorkspace(e.target.checked)}
                />
                Delete local clone directory on deactivation after final push completes
              </label>
            )}
          </div>
        </>
      )}

      {job && (
        <div className="card">
          <div className="card-header">
            <h3 style={{ margin: 0 }}>Transition State Machine Job</h3>
            <span
              className={`badge ${job.status === 'succeeded' ? 'badge-ok' : job.status === 'failed' ? 'badge-err' : 'badge-warn'}`}
            >
              {job.status} · {job.progress}%
            </span>
          </div>
          <div className="meter-track" style={{ marginBottom: 12 }}>
            <div
              className={`meter-fill ${job.status === 'failed' ? 'danger' : ''}`}
              style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }}
            />
          </div>
          <table>
            <tbody>
              <tr>
                <th>Job ID</th>
                <td className="mono">{job.jobId}</td>
              </tr>
              <tr>
                <th>Action / Phase</th>
                <td className="mono">
                  {job.action} → {job.state}
                </td>
              </tr>
              {job.error && (
                <tr>
                  <th>Error</th>
                  <td className="mono" style={{ color: 'var(--danger)' }}>
                    {job.error}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {preflight && (
        <div className="card">
          <div className="card-header">
            <h3 style={{ margin: 0 }}>Preflight Verification Matrix</h3>
            <span className={`badge ${preflight.eligible ? 'badge-ok' : 'badge-err'}`}>
              {preflight.eligible ? 'Eligible for Activation' : 'Blocked'}
            </span>
          </div>
          <p className="mono" style={{ marginTop: 0, color: 'var(--text-muted)' }}>
            Est. Repo: {formatMiB(preflight.estimatedRepoBytes)} · Required:{' '}
            {formatMiB(preflight.requiredDiskBytes)} · Free Disk:{' '}
            {formatMiB(preflight.freeDiskBytes)}
          </p>
          <table>
            <thead>
              <tr>
                <th>Check</th>
                <th>Status</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {PREFLIGHT_LABELS.map(({ key, label }) => {
                const check = preflight.checks[key];
                return (
                  <tr key={key}>
                    <th>{label}</th>
                    <td>
                      <span className={`badge ${check.ok ? 'badge-ok' : 'badge-err'}`}>
                        {check.ok && <IconCheck size={11} />}
                        <span>{check.ok ? 'PASS' : 'FAIL'}</span>
                      </span>
                    </td>
                    <td>{check.summary}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
