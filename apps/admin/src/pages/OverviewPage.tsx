import { useCallback, useEffect, useState } from 'react';
import { adminFetch, type MemoryStatusDto } from '../api/client.js';
import { useSession } from '../state/session.js';

interface MetricsPayload {
  lifecycleState: string;
  scheduler: {
    requestsTotal: number;
    retriesTotal: number;
    activeCount: number;
    quota: {
      limit?: number;
      remaining?: number;
      secondaryThrottlesTotal?: number;
    };
  };
  cache: {
    hits: number;
    misses: number;
    entryCount: number;
    currentBytes: number;
    maxBytes: number;
  };
  coordinator: { queueLength: number; completedTotal: number };
  memory: MemoryStatusDto & { sample?: { selfRssMb?: number } };
}

export function OverviewPage() {
  const { setupState } = useSession();
  const [metrics, setMetrics] = useState<MetricsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await adminFetch<MetricsPayload>('/admin/metrics');
      setMetrics(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load metrics');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const hitRate =
    metrics && metrics.cache.hits + metrics.cache.misses > 0
      ? Math.round((metrics.cache.hits / (metrics.cache.hits + metrics.cache.misses)) * 100)
      : 0;

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <h2 style={{ margin: 0 }}>Server Overview</h2>
        <button type="button" className="btn" onClick={() => void refresh()}>
          Refresh
        </button>
      </div>

      {error && <div className="banner banner-err">{error}</div>}

      <div className="grid-4" style={{ marginBottom: 18 }}>
        <div className="card">
          <div className="stat-label">Lifecycle State</div>
          <div className="stat-value">
            <span
              className={`badge ${setupState?.lifecycleState === 'ready' ? 'badge-ok' : 'badge-warn'}`}
            >
              {setupState?.lifecycleState ?? 'unknown'}
            </span>
          </div>
        </div>
        <div className="card">
          <div className="stat-label">RSS / Effective Cap</div>
          <div className="stat-value">
            {metrics
              ? `${metrics.memory.sample?.selfRssMb ?? '—'} / ${metrics.memory.effectiveCeilingMb} MB`
              : '—'}
          </div>
        </div>
        <div className="card">
          <div className="stat-label">GitHub Quota Remaining</div>
          <div className="stat-value">
            {metrics && metrics.scheduler.quota.remaining !== undefined
              ? `${metrics.scheduler.quota.remaining} / ${metrics.scheduler.quota.limit ?? '?'}`
              : '—'}
          </div>
        </div>
        <div className="card">
          <div className="stat-label">Cache Hit Rate</div>
          <div className="stat-value">{hitRate}%</div>
        </div>
      </div>

      <div className="card">
        <h3>Repository &amp; Coordinator Summary</h3>
        <table>
          <tbody>
            <tr>
              <th>Repository</th>
              <td className="mono">{setupState?.repository ?? 'Not linked'}</td>
            </tr>
            <tr>
              <th>Branch</th>
              <td className="mono">{setupState?.branch ?? '—'}</td>
            </tr>
            <tr>
              <th>Commit Queue Depth</th>
              <td>{metrics?.coordinator.queueLength ?? 0} queued</td>
            </tr>
            <tr>
              <th>Committed Writes</th>
              <td>{metrics?.coordinator.completedTotal ?? 0}</td>
            </tr>
            <tr>
              <th>Cached Documents</th>
              <td>
                {metrics?.cache.entryCount ?? 0} entries (
                {Math.round((metrics?.cache.currentBytes ?? 0) / 1024)} KB)
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
