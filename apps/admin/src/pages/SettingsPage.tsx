import { useEffect, useState } from 'react';
import { AdminApiError, adminFetch, setCsrfToken, type RepoSettingsDto } from '../api/client.js';
import { IconCheck, IconCpu, IconRefresh, IconShield, IconSliders } from '../components/Icons.js';
import { LoadingSpinner, SkeletonCards } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';

const MEMORY_PROFILES: Array<{
  mode: 'constrained' | 'auto' | 'capped';
  title: string;
  desc: string;
}> = [
  {
    mode: 'constrained',
    title: 'Constrained (512 MB)',
    desc: 'Default compact envelope targeting low-RAM containers & free-tier hosts.',
  },
  {
    mode: 'auto',
    title: 'Auto Headroom',
    desc: 'Inspects cgroup/OS available memory natively and shrinks fast on neighbor pressure.',
  },
  {
    mode: 'capped',
    title: 'Capped Ceiling',
    desc: 'Locks usage below your explicit MB ceiling while respecting shared host headroom.',
  },
];

export function SettingsPage() {
  const {
    data: settingsRes,
    loading,
    refreshing,
    error: loadError,
    reload,
  } = useAsyncResource<{ settings: RepoSettingsDto }>(
    (signal) => adminFetch<{ settings: RepoSettingsDto }>('/admin/settings', { signal }),
    'settings',
    { fallbackError: 'Failed to load server settings.', clearOnScopeChange: false }
  );
  const settings = settingsRes?.settings ?? null;

  const [memMode, setMemMode] = useState<'constrained' | 'auto' | 'capped'>('constrained');
  const [userCapMb, setUserCapMb] = useState('800');
  const [restartRequired, setRestartRequired] = useState(false);

  const [freshnessPolicy, setFreshnessPolicy] = useState<
    'bounded-ttl' | 'manual-refresh' | 'verify-head'
  >('bounded-ttl');
  const [ttlMs, setTtlMs] = useState('60000');
  const [maxDocBytes, setMaxDocBytes] = useState('524288');
  const [requireIfMatch, setRequireIfMatch] = useState(true);
  const [shutdownGraceMs, setShutdownGraceMs] = useState('45000');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [savingMemory, setSavingMemory] = useState(false);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [rotatingPassword, setRotatingPassword] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setMemMode(settings.memory.mode);
    if (settings.memory.userCapMb) setUserCapMb(String(settings.memory.userCapMb));
    setFreshnessPolicy(settings.cache.freshnessPolicy);
    setTtlMs(String(settings.cache.ttlMs));
    setMaxDocBytes(String(settings.limits.maxDocumentBytes));
    setRequireIfMatch(settings.limits.requireIfMatch);
    setShutdownGraceMs(String(settings.timeouts.shutdownGraceMs));
  }, [settings]);

  const handleSaveMemory = async (): Promise<void> => {
    setError(null);
    setMessage(null);
    setSavingMemory(true);
    try {
      const capNum = memMode === 'capped' ? Number(userCapMb) : undefined;
      const res = await adminFetch<{ restartRequired: boolean; effectiveCeilingMb: number }>(
        '/admin/settings/memory',
        {
          method: 'PUT',
          body: {
            mode: memMode,
            ...(capNum !== undefined ? { userCapMb: capNum } : {}),
          },
        }
      );
      setRestartRequired(res.restartRequired);
      setMessage(
        `Saved memory profile (${memMode}). Live effective ceiling: ${res.effectiveCeilingMb} MB.`
      );
      await reload({ clearStale: false });
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to update memory profile.');
    } finally {
      setSavingMemory(false);
    }
  };

  const handleSaveGeneral = async (): Promise<void> => {
    if (!settings) return;
    setError(null);
    setMessage(null);
    setSavingGeneral(true);
    try {
      await adminFetch('/admin/settings/general', {
        method: 'PUT',
        body: {
          ...settings,
          cache: { freshnessPolicy, ttlMs: Number(ttlMs) },
          limits: { ...settings.limits, maxDocumentBytes: Number(maxDocBytes), requireIfMatch },
          timeouts: { ...settings.timeouts, shutdownGraceMs: Number(shutdownGraceMs) },
        },
      });
      setMessage('General settings committed to .gitdb/settings.json.');
      await reload({ clearStale: false });
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to save settings.');
    } finally {
      setSavingGeneral(false);
    }
  };

  const handleRotatePassword = async (): Promise<void> => {
    setError(null);
    setMessage(null);
    setRotatingPassword(true);
    try {
      const res = await adminFetch<{ csrfToken: string }>('/admin/auth/password', {
        method: 'PUT',
        body: { currentPassword, newPassword },
      });
      setCsrfToken(res.csrfToken);
      setCurrentPassword('');
      setNewPassword('');
      setMessage('Admin password updated and prior sessions invalidated.');
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Password rotation failed.');
    } finally {
      setRotatingPassword(false);
    }
  };

  const displayError = error ?? loadError;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Server Settings &amp; Security</h2>
          <p className="page-desc">
            Changes persist directly to <span className="mono">.gitdb/settings.json</span> and{' '}
            <span className="mono">.gitdb/auth.json</span> inside your repository.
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

      {displayError && <div className="banner banner-err">{displayError}</div>}
      {message && <div className="banner banner-ok">{message}</div>}
      {restartRequired && (
        <div className="banner banner-warn">
          Memory cap was raised above current V8 startup heap limit — restart the server/supervisor
          process for V8 heap expansion to take effect cleanly.
        </div>
      )}

      {loading && !settings ? (
        <SkeletonCards count={2} columns={2} />
      ) : (
        <>
          <div className="card">
            <div className="card-header">
              <h3 style={{ margin: 0 }}>Memory Profile &amp; Shared-Host Guard</h3>
              <IconCpu size={15} style={{ color: 'var(--text-muted)' }} />
            </div>
            <div className="grid-3">
              {MEMORY_PROFILES.map((item) => {
                const active = memMode === item.mode;
                return (
                  <button
                    key={item.mode}
                    type="button"
                    className={`option-card ${active ? 'active' : ''}`}
                    onClick={() => setMemMode(item.mode)}
                  >
                    <div
                      className="row"
                      style={{ justifyContent: 'space-between', marginBottom: 6 }}
                    >
                      <strong style={{ fontSize: 13.5 }}>{item.title}</strong>
                      {active && <IconCheck size={14} style={{ color: 'var(--accent)' }} />}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{item.desc}</div>
                  </button>
                );
              })}
            </div>

            {memMode === 'capped' && (
              <div style={{ maxWidth: 320 }}>
                <label htmlFor="userCapInput">User Memory Cap (MB, minimum 256)</label>
                <input
                  id="userCapInput"
                  type="number"
                  min={256}
                  value={userCapMb}
                  onChange={(e) => setUserCapMb(e.target.value)}
                />
              </div>
            )}

            <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={savingMemory}
                onClick={() => void handleSaveMemory()}
              >
                {savingMemory ? (
                  <>
                    <LoadingSpinner size="sm" />
                    <span>Saving…</span>
                  </>
                ) : (
                  'Save Memory Profile'
                )}
              </button>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h3 style={{ margin: 0 }}>Cache, Limits &amp; Timeouts</h3>
              <IconSliders size={15} style={{ color: 'var(--text-muted)' }} />
            </div>
            <div className="grid-2">
              <div>
                <label htmlFor="cachePolicy">Cache Freshness Policy</label>
                <select
                  id="cachePolicy"
                  value={freshnessPolicy}
                  onChange={(e) =>
                    setFreshnessPolicy(
                      e.target.value as 'bounded-ttl' | 'manual-refresh' | 'verify-head'
                    )
                  }
                >
                  <option value="bounded-ttl">bounded-ttl (fast bounded reads)</option>
                  <option value="manual-refresh">manual-refresh</option>
                  <option value="verify-head">verify-head (recheck remote HEAD)</option>
                </select>
              </div>
              <div>
                <label htmlFor="ttlInput">Cache TTL (ms)</label>
                <input
                  id="ttlInput"
                  type="number"
                  value={ttlMs}
                  onChange={(e) => setTtlMs(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="docLimitInput">Max Document Size (bytes)</label>
                <input
                  id="docLimitInput"
                  type="number"
                  value={maxDocBytes}
                  onChange={(e) => setMaxDocBytes(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="graceInput">Shutdown Drain Grace (ms)</label>
                <input
                  id="graceInput"
                  type="number"
                  value={shutdownGraceMs}
                  onChange={(e) => setShutdownGraceMs(e.target.value)}
                />
              </div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 14 }}>
              <input
                style={{ width: 'auto' }}
                type="checkbox"
                checked={requireIfMatch}
                onChange={(e) => setRequireIfMatch(e.target.checked)}
              />
              Require <span className="mono">If-Match</span> revision header on PATCH / PUT / DELETE
            </label>
            <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!settings || savingGeneral}
                onClick={() => void handleSaveGeneral()}
              >
                {savingGeneral ? (
                  <>
                    <LoadingSpinner size="sm" />
                    <span>Saving…</span>
                  </>
                ) : (
                  'Save General Settings'
                )}
              </button>
            </div>
          </div>
        </>
      )}

      <div className="card">
        <div className="card-header">
          <h3 style={{ margin: 0 }}>Rotate Admin Password</h3>
          <IconShield size={15} style={{ color: 'var(--text-muted)' }} />
        </div>
        <div className="grid-2">
          <div>
            <label htmlFor="curPass">Current Password</label>
            <input
              id="curPass"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="newPass">New Password (min 10 chars)</label>
            <input
              id="newPass"
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
        </div>
        <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn"
            disabled={rotatingPassword || !currentPassword || newPassword.length < 10}
            onClick={() => void handleRotatePassword()}
          >
            {rotatingPassword ? (
              <>
                <LoadingSpinner size="sm" />
                <span>Updating…</span>
              </>
            ) : (
              'Update Password'
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
