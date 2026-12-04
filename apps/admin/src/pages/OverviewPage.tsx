import { useState } from 'react';
import { adminFetch, type MemoryStatusDto } from '../api/client.js';
import type { RoutePath } from '../App.js';
import {
  IconCheck,
  IconCopy,
  IconCpu,
  IconDatabase,
  IconGitBranch,
  IconKey,
  IconRefresh,
} from '../components/Icons.js';
import { LoadingSpinner, SkeletonCards } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';
import { useSession } from '../state/session.js';

interface MetricsPayload {
  lifecycleState: string;
  activeMode?: 'github-api' | 'local-git';
  http?: {
    total: number;
    latencySumMs: number;
    latencyCount: number;
  };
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
  coordinator: { queueLength: number; completedTotal: number; inFlight?: boolean };
  writes?: { conflictsTotal: number };
  memory: MemoryStatusDto & { sample?: { selfRssMb?: number } };
}

export function OverviewPage({ onNavigate }: { onNavigate?: (path: RoutePath) => void }) {
  const { setupState } = useSession();
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const {
    data: metrics,
    loading,
    refreshing,
    error,
    reload,
  } = useAsyncResource<MetricsPayload>(
    (signal) => adminFetch<MetricsPayload>('/admin/metrics', { signal }),
    'overview',
    { fallbackError: 'Failed to load metrics', clearOnScopeChange: false }
  );

  const hitRate =
    metrics && metrics.cache.hits + metrics.cache.misses > 0
      ? Math.round((metrics.cache.hits / (metrics.cache.hits + metrics.cache.misses)) * 100)
      : 0;

  const rssMb = metrics?.memory.currentUsage?.rssMb ?? metrics?.memory.sample?.selfRssMb ?? 0;
  const capMb = metrics?.memory.effectiveCeilingMb ?? 512;
  const rssPct = capMb > 0 ? Math.min(100, Math.round((rssMb / capMb) * 100)) : 0;

  const quotaRemaining = metrics?.scheduler.quota.remaining;
  const quotaLimit = metrics?.scheduler.quota.limit;
  const quotaPct =
    quotaRemaining !== undefined && quotaLimit && quotaLimit > 0
      ? Math.min(100, Math.round((quotaRemaining / quotaLimit) * 100))
      : 100;

  const endpointBase = window.location.origin;
  const curlSnippet = `curl -s ${endpointBase}/api/v1/collections \\\n  -H "Authorization: Bearer gdb_live_YOUR_API_KEY"`;

  const copyCurl = (): void => {
    void navigator.clipboard?.writeText(curlSnippet);
    setCopiedSnippet(true);
    setTimeout(() => setCopiedSnippet(false), 1800);
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Database Cluster Overview</h2>
          <p className="page-desc">
            Live telemetry across storage persistence, GitHub API quota, commit coordinator, and
            process memory envelope.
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
                <span>Refresh Telemetry</span>
              </>
            )}
          </button>
        </div>
      </div>

      {error && <div className="banner banner-err">{error}</div>}

      {loading && !metrics ? (
        <SkeletonCards count={4} columns={4} />
      ) : (
        <div className="grid-4" style={{ marginBottom: 18 }}>
          <div className="kpi-card">
            <div className="kpi-top">
              <span className="stat-label">Engine &amp; State</span>
              <IconGitBranch size={15} />
            </div>
            <div className="row" style={{ gap: 8 }}>
              <span
                className={`badge ${setupState?.lifecycleState === 'ready' ? 'badge-ok' : 'badge-warn'}`}
              >
                {setupState?.lifecycleState ?? 'unknown'}
              </span>
              <span className="badge badge-accent">{metrics?.activeMode ?? 'github-api'}</span>
            </div>
            <div className="stat-sub mono">{setupState?.repository ?? 'Repository unlinked'}</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-top">
              <span className="stat-label">Process RSS / Ceiling</span>
              <IconCpu size={15} />
            </div>
            <div className="stat-value">{metrics ? `${rssMb} / ${capMb} MB` : '—'}</div>
            <div className="meter-track">
              <div
                className={`meter-fill ${rssPct >= 92 ? 'danger' : rssPct >= 85 ? 'warn' : ''}`}
                style={{ width: `${rssPct}%` }}
              />
            </div>
            <div className="stat-sub">
              {metrics ? `${rssPct}% of ${metrics.memory.profile} ceiling` : 'Loading headroom...'}
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-top">
              <span className="stat-label">GitHub Quota Remaining</span>
              <IconGitBranch size={15} />
            </div>
            <div className="stat-value">
              {quotaRemaining !== undefined ? `${quotaRemaining} / ${quotaLimit ?? '?'}` : '—'}
            </div>
            <div className="meter-track">
              <div
                className={`meter-fill info ${quotaPct < 15 ? 'warn' : ''}`}
                style={{ width: `${quotaRemaining !== undefined ? quotaPct : 0}%` }}
              />
            </div>
            <div className="stat-sub">
              {metrics
                ? `${metrics.scheduler.requestsTotal} scheduled · ${metrics.scheduler.retriesTotal} retries`
                : 'No telemetry yet'}
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-top">
              <span className="stat-label">Buffer LRU Hit Rate</span>
              <IconDatabase size={15} />
            </div>
            <div className="stat-value">{hitRate}%</div>
            <div className="meter-track">
              <div className="meter-fill" style={{ width: `${hitRate}%` }} />
            </div>
            <div className="stat-sub">
              {metrics
                ? `${metrics.cache.hits} hits · ${metrics.cache.misses} misses (${metrics.cache.entryCount} docs)`
                : '—'}
            </div>
          </div>
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3 style={{ margin: 0 }}>Repository &amp; Write Coordinator</h3>
            <span className="badge badge-neutral">Single-Writer Serialized</span>
          </div>
          <table>
            <tbody>
              <tr>
                <th>Connected Repository</th>
                <td className="mono">{setupState?.repository ?? 'Not linked'}</td>
              </tr>
              <tr>
                <th>Target Branch</th>
                <td className="mono">{setupState?.branch ?? '—'}</td>
              </tr>
              <tr>
                <th>Active Storage Mode</th>
                <td className="mono">{metrics?.activeMode ?? 'github-api'}</td>
              </tr>
              <tr>
                <th>Commit Queue Depth</th>
                <td className="mono">{metrics?.coordinator.queueLength ?? 0} queued</td>
              </tr>
              <tr>
                <th>Committed Writes</th>
                <td className="mono">{metrics?.coordinator.completedTotal ?? 0} total</td>
              </tr>
              <tr>
                <th>Optimistic Conflicts (409/412)</th>
                <td className="mono">{metrics?.writes?.conflictsTotal ?? 0}</td>
              </tr>
              <tr>
                <th>Clean Cache Footprint</th>
                <td className="mono">
                  {metrics?.cache.entryCount ?? 0} docs (
                  {Math.round((metrics?.cache.currentBytes ?? 0) / 1024)} KB)
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="card-header">
            <h3 style={{ margin: 0 }}>Connect Application SDK or REST</h3>
            <button type="button" className="btn btn-sm" onClick={copyCurl}>
              {copiedSnippet ? <IconCheck size={13} /> : <IconCopy size={13} />}
              <span>{copiedSnippet ? 'Copied' : 'Copy cURL'}</span>
            </button>
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 0 }}>
            Issue a scoped <span className="mono">gdb_live_...</span> key under{' '}
            <strong>API Access Keys</strong>, then query your collections from Node.js, Express,
            Next.js, or HTTP clients:
          </p>
          <pre className="code-block">{curlSnippet}</pre>

          {onNavigate && (
            <div className="row" style={{ marginTop: 16 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onNavigate('/collections')}
              >
                <IconDatabase size={14} />
                <span>Browse Collections</span>
              </button>
              <button type="button" className="btn" onClick={() => onNavigate('/keys')}>
                <IconKey size={14} />
                <span>Create API Key</span>
              </button>
              <button type="button" className="btn" onClick={() => onNavigate('/cache')}>
                <IconCpu size={14} />
                <span>Inspect Memory</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
