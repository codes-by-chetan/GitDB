import { useState } from 'react';
import { AdminApiError, adminFetch, type MemoryStatusDto } from '../api/client.js';
import { IconCpu, IconRefresh, IconTrash } from '../components/Icons.js';
import { LoadingSpinner, SkeletonCards } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';

interface CacheMetricsResponse {
  cache: {
    hits: number;
    misses: number;
    evictions: number;
    pressureEvictions: number;
    currentBytes: number;
    maxBytes: number;
    entryCount: number;
  };
  metadata: {
    index: { bytes: number; maxBytes: number; entries: number; evictions: number };
  } | null;
}

export function CacheMemoryPage() {
  const {
    data,
    loading,
    refreshing,
    error: loadError,
    reload,
  } = useAsyncResource<{ memory: MemoryStatusDto; metrics: CacheMetricsResponse }>(
    async (signal) => {
      const [memory, metrics] = await Promise.all([
        adminFetch<MemoryStatusDto>('/admin/system/memory', { signal }),
        adminFetch<CacheMetricsResponse>('/admin/metrics', { signal }),
      ]);
      return { memory, metrics };
    },
    'cache-memory',
    { fallbackError: 'Failed to load memory status.', clearOnScopeChange: false }
  );
  const memory = data?.memory ?? null;
  const metrics = data?.metrics ?? null;

  const [flushing, setFlushing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleFlush = async (): Promise<void> => {
    setActionError(null);
    setMessage(null);
    setFlushing(true);
    try {
      const res = await adminFetch<{ clearedEntries: number }>('/admin/cache/flush', {
        method: 'POST',
      });
      setMessage(`Cleared ${res.clearedEntries} cached Buffer documents.`);
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Cache flush failed.');
    } finally {
      setFlushing(false);
    }
  };

  const totalCap = memory?.effectiveCeilingMb ?? 512;
  const p = memory?.partitions;
  const pct = (mb: number): string =>
    `${totalCap > 0 ? Math.max(2, Math.round((mb / totalCap) * 100)) : 0}%`;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Adaptive Memory &amp; Buffer Cache</h2>
          <p className="page-desc">
            Self-inspecting host/cgroup headroom budget, RSS watchdog pressure shedding, and UTF-8
            Buffer LRU occupancy.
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
          <button
            type="button"
            className="btn btn-danger"
            disabled={flushing || loading}
            onClick={() => void handleFlush()}
          >
            {flushing ? (
              <>
                <LoadingSpinner size="sm" />
                <span>Flushing…</span>
              </>
            ) : (
              <>
                <IconTrash size={14} />
                <span>Flush Clean Cache</span>
              </>
            )}
          </button>
        </div>
      </div>

      {(actionError ?? loadError) && (
        <div className="banner banner-err">{actionError ?? loadError}</div>
      )}
      {message && <div className="banner banner-ok">{message}</div>}
      {memory?.restartRequired && (
        <div className="banner banner-warn">
          Configured target V8 heap ({memory.targetWorkerHeapMb} MB) exceeds current worker boot
          limit ({memory.workerHeapLimitMb} MB). Restart the server/supervisor to expand V8 heap.
        </div>
      )}

      {loading && !memory && <SkeletonCards count={4} columns={4} />}

      {memory && (
        <>
          <div className="grid-4" style={{ marginBottom: 16 }}>
            <div className="kpi-card">
              <div className="kpi-top">
                <span className="stat-label">Profile</span>
                <IconCpu size={14} />
              </div>
              <div className="stat-value">
                {memory.profile}
                {memory.userCapMb ? ` (${memory.userCapMb})` : ''}
              </div>
              <div className="stat-sub">V8 heap limit: {memory.workerHeapLimitMb} MB</div>
            </div>
            <div className="kpi-card">
              <div className="stat-label">Hardware Ceiling</div>
              <div className="stat-value">{memory.hardwareCeilingMb} MB</div>
              <div className="stat-sub">OS / cgroup hardware boundary</div>
            </div>
            <div className="kpi-card">
              <div className="stat-label">Live Host Headroom</div>
              <div className="stat-value">{memory.availableHeadroomMb} MB</div>
              <div className="stat-sub">Recomputed continuously</div>
            </div>
            <div className="kpi-card">
              <div className="stat-label">Effective Shared Cap</div>
              <div className="stat-value">{memory.effectiveCeilingMb} MB</div>
              <div className="stat-sub">
                RSS ratio: {Math.round(memory.pressure.rssRatio * 100)}%
              </div>
            </div>
          </div>

          {p && (
            <div className="card">
              <div className="card-header">
                <h3 style={{ margin: 0 }}>Dynamic Memory Partition Allocation ({totalCap} MB)</h3>
                <span
                  className={`badge ${memory.pressure.level === 'normal' ? 'badge-ok' : memory.pressure.level === 'soft' ? 'badge-warn' : 'badge-err'}`}
                >
                  Pressure: {memory.pressure.level}
                </span>
              </div>
              <div className="meter-track" style={{ height: 12 }}>
                <div
                  style={{ width: pct(p.baselineMb), background: '#64748b' }}
                  title={`Baseline: ${p.baselineMb} MB`}
                />
                <div
                  style={{ width: pct(p.cacheMb), background: '#10b981' }}
                  title={`Buffer LRU Cache: ${p.cacheMb} MB`}
                />
                <div
                  style={{ width: pct(p.metadataMb), background: '#38bdf8' }}
                  title={`Metadata Index: ${p.metadataMb} MB`}
                />
                <div
                  style={{ width: pct(p.gitReserveMb), background: '#f59e0b' }}
                  title={`Git Reserve: ${p.gitReserveMb} MB`}
                />
              </div>
              <div className="partition-legend">
                <span>
                  <span className="legend-dot" style={{ background: '#64748b' }} />
                  Baseline &amp; Native ({p.baselineMb} MB)
                </span>
                <span>
                  <span className="legend-dot" style={{ background: '#10b981' }} />
                  Buffer LRU Cache ({p.cacheMb} MB)
                </span>
                <span>
                  <span className="legend-dot" style={{ background: '#38bdf8' }} />
                  Metadata SHA Index ({p.metadataMb} MB)
                </span>
                <span>
                  <span className="legend-dot" style={{ background: '#f59e0b' }} />
                  Git Subprocess Reserve ({p.gitReserveMb} MB)
                </span>
              </div>
            </div>
          )}

          <div className="grid-2">
            <div className="card">
              <h3>Live Process Usage</h3>
              <table>
                <tbody>
                  <tr>
                    <th>RSS Resident Set</th>
                    <td className="mono">{memory.currentUsage.rssMb} MB</td>
                  </tr>
                  <tr>
                    <th>V8 Heap Used / Limit</th>
                    <td className="mono">
                      {memory.currentUsage.heapUsedMb} / {memory.workerHeapLimitMb} MB
                    </td>
                  </tr>
                  <tr>
                    <th>External / ArrayBuffers</th>
                    <td className="mono">
                      {memory.currentUsage.externalMb} MB / {memory.currentUsage.arrayBuffersMb} MB
                    </td>
                  </tr>
                  <tr>
                    <th>Pressure Shedding</th>
                    <td className="mono">
                      {memory.pressure.shedNonEssentialReads ? 'Shedding GETs (503)' : 'Inactive'} ·{' '}
                      {memory.pressure.pressureEvictionsTotal} evictions
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="card">
              <h3>Buffer LRU &amp; Git Pack Bounds</h3>
              <table>
                <tbody>
                  <tr>
                    <th>Buffer LRU Target / Live</th>
                    <td className="mono">
                      {memory.partitions.cacheMb} MB /{' '}
                      {Math.round((metrics?.cache.currentBytes ?? 0) / (1024 * 1024))} MB (
                      {metrics?.cache.entryCount ?? 0} docs)
                    </td>
                  </tr>
                  <tr>
                    <th>Metadata Index Target / Live</th>
                    <td className="mono">
                      {memory.partitions.metadataMb} MB /{' '}
                      {Math.round(((metrics?.metadata?.index.bytes ?? 0) / (1024 * 1024)) * 100) /
                        100}{' '}
                      MB ({metrics?.metadata?.index.entries ?? 0} SHAs)
                    </td>
                  </tr>
                  <tr>
                    <th>Git Pack Window / Limit</th>
                    <td className="mono">
                      {memory.partitions.gitPackWindowMemoryMb}m /{' '}
                      {memory.partitions.gitPackSizeLimitMb}m
                    </td>
                  </tr>
                  <tr>
                    <th>Delta Base Cache Limit</th>
                    <td className="mono">{memory.partitions.gitDeltaBaseCacheLimitMb}m</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
