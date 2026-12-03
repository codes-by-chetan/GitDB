import { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminFetch, setCsrfToken, type RepoSettingsDto } from '../api/client.js';

export function SettingsPage() {
  const [settings, setSettings] = useState<RepoSettingsDto | null>(null);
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

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await adminFetch<{ settings: RepoSettingsDto }>('/admin/settings');
    const s = res.settings;
    setSettings(s);
    setMemMode(s.memory.mode);
    if (s.memory.userCapMb) setUserCapMb(String(s.memory.userCapMb));
    setFreshnessPolicy(s.cache.freshnessPolicy);
    setTtlMs(String(s.cache.ttlMs));
    setMaxDocBytes(String(s.limits.maxDocumentBytes));
    setRequireIfMatch(s.limits.requireIfMatch);
    setShutdownGraceMs(String(s.timeouts.shutdownGraceMs));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveMemory = async (): Promise<void> => {
    setError(null);
    setMessage(null);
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
      await load();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to update memory profile.');
    }
  };

  const handleSaveGeneral = async (): Promise<void> => {
    if (!settings) return;
    setError(null);
    setMessage(null);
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
      await load();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to save settings.');
    }
  };

  const handleRotatePassword = async (): Promise<void> => {
    setError(null);
    setMessage(null);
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
    }
  };

  return (
    <div>
      <h2>Server Settings</h2>
      {error && <div className="banner banner-err">{error}</div>}
      {message && <div className="banner banner-ok">{message}</div>}
      {restartRequired && (
        <div className="banner banner-warn">
          Memory cap was raised above current V8 startup heap limit — restart the server/supervisor
          process for V8 heap expansion to take effect cleanly.
        </div>
      )}

      <div className="card">
        <h3>Memory Profile &amp; Shared-Host Guard</h3>
        <label htmlFor="memMode">Profile Mode</label>
        <select
          id="memMode"
          value={memMode}
          onChange={(e) => setMemMode(e.target.value as 'constrained' | 'auto' | 'capped')}
        >
          <option value="constrained">Constrained (512 MB Default)</option>
          <option value="auto">Auto (Self-Inspect OS &amp; Cgroup Live Headroom)</option>
          <option value="capped">Capped (User RAM Ceiling + Shared-Host Clamp)</option>
        </select>

        {memMode === 'capped' && (
          <div>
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

        <div style={{ marginTop: 14 }}>
          <button type="button" className="btn btn-primary" onClick={() => void handleSaveMemory()}>
            Save Memory Profile
          </button>
        </div>
      </div>

      <div className="card">
        <h3>Cache, Limits &amp; Timeouts</h3>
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
              <option value="bounded-ttl">bounded-ttl</option>
              <option value="manual-refresh">manual-refresh</option>
              <option value="verify-head">verify-head</option>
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
          Require If-Match revision header on PATCH / PUT / DELETE
        </label>
        <div style={{ marginTop: 14 }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleSaveGeneral()}
          >
            Save General Settings
          </button>
        </div>
      </div>

      <div className="card">
        <h3>Rotate Admin Password</h3>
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
        <div style={{ marginTop: 14 }}>
          <button type="button" className="btn" onClick={() => void handleRotatePassword()}>
            Update Password
          </button>
        </div>
      </div>
    </div>
  );
}
