import { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminFetch } from '../api/client.js';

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
  progress: string;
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
  const [status, setStatus] = useState<StorageStatusDto | null>(null);
  const [preflight, setPreflight] = useState<LocalGitPreflightReport | null>(null);
  const [job, setJob] = useState<StorageTransitionJob | null>(null);
  const [removeWorkspace, setRemoveWorkspace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    const res = await adminFetch<StorageStatusDto>('/admin/storage/status');
    setStatus(res);
    if (res.activeJob) {
      setJob(res.activeJob);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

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
              setNotice(`Storage job "${latest.action}" completed: ${latest.progress}`);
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
    setBusy(true);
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
          ? 'Local-git preflight passed all checks.'
          : 'Local-git preflight flagged blocking checks.'
      );
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Preflight failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleActivate = async (): Promise<void> => {
    setBusy(true);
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
      setBusy(false);
    }
  };

  const handleDeactivate = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const started = await adminFetch<StorageTransitionJob>(
        '/admin/storage/local-git/deactivate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ removeCloneWorkspace: removeWorkspace }),
        }
      );
      setJob(started);
      setNotice(`Started fallback job ${started.jobId} back to github-api.`);
      await loadStatus();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Deactivation request failed.');
    } finally {
      setBusy(false);
    }
  };

  const jobRunning = job?.status === 'running';
  const isLocalGit = status?.activeMode === 'local-git';

  return (
    <div>
      <h2>Storage Engine Mode</h2>
      {error && <div className="banner banner-err">{error}</div>}
      {notice && <div className="banner banner-ok">{notice}</div>}
      {preflight?.ephemeralWarning && (
        <div className="banner banner-warn">{preflight.ephemeralWarning}</div>
      )}

      <div className="card" style={{ marginBottom: 16 }}>
        <h3>Current Persistence Backend</h3>
        <table>
          <tbody>
            <tr>
              <th>Active Mode</th>
              <td>
                <span className="badge badge-ok">{status?.activeMode ?? 'github-api'}</span>
              </td>
            </tr>
            <tr>
              <th>Desired Mode</th>
              <td className="mono">{status?.desiredMode ?? 'github-api'}</td>
            </tr>
            <tr>
              <th>Transition State</th>
              <td className="mono">{status?.state ?? 'api-ready'}</td>
            </tr>
            <tr>
              <th>Repository / Branch</th>
              <td className="mono">
                {status?.repository ?? '—'} @ {status?.branch ?? '—'}
              </td>
            </tr>
            <tr>
              <th>Active Clone Workspace</th>
              <td className="mono">{status?.activeCloneDir ?? 'None (API mode)'}</td>
            </tr>
          </tbody>
        </table>

        <div className="row" style={{ marginTop: 16, flexWrap: 'wrap', gap: 10 }}>
          <button
            type="button"
            className="btn"
            disabled={busy || jobRunning}
            onClick={() => void handlePreflight()}
          >
            Run Local-Git Preflight
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || jobRunning || isLocalGit}
            onClick={() => void handleActivate()}
          >
            Activate Local-Git Mode
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || jobRunning || !isLocalGit}
            onClick={() => void handleDeactivate()}
          >
            Fallback to GitHub API
          </button>
          {isLocalGit && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={removeWorkspace}
                onChange={(e) => setRemoveWorkspace(e.target.checked)}
              />
              Remove local clone directory after flush
            </label>
          )}
        </div>
      </div>

      {job && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h3>Latest Transition Job</h3>
          <table>
            <tbody>
              <tr>
                <th>Job ID</th>
                <td className="mono">{job.jobId}</td>
              </tr>
              <tr>
                <th>Action / State</th>
                <td className="mono">
                  {job.action} → {job.state} ({job.status})
                </td>
              </tr>
              <tr>
                <th>Progress</th>
                <td>{job.progress}</td>
              </tr>
              {job.error && (
                <tr>
                  <th>Error</th>
                  <td className="mono">{job.error}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {preflight && (
        <div className="card">
          <h3>
            Local-Git Preflight Report ({preflight.eligible ? 'Eligible' : 'Blocked'}) — Sampled{' '}
            {preflight.sampledAt}
          </h3>
          <p className="mono" style={{ marginTop: 4 }}>
            Estimated Repo: {formatMiB(preflight.estimatedRepoBytes)} | Required Disk:{' '}
            {formatMiB(preflight.requiredDiskBytes)} | Free Disk:{' '}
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
                      <span className={check.ok ? 'badge badge-ok' : 'banner banner-err'}>
                        {check.ok ? 'PASS' : 'FAIL'}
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
