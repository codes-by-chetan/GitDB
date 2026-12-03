import { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminFetch, type MemoryStatusDto } from '../api/client.js';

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
  const [memory, setMemory] = useState<MemoryStatusDto | null>(null);
  const [metrics, setMetrics] = useState<CacheMetricsResponse | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [mem, met] = await Promise.all([
        adminFetch<MemoryStatusDto>('/admin/system/memory'),
        adminFetch<CacheMetricsResponse>('/admin/metrics'),
      ]);
      setMemory(mem);
      setMetrics(met);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to load memory status.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleFlush = async (): Promise<void> => {
    setError(null);
    setMessage(null);
    try {
      const res = await adminFetch<{ clearedEntries: number }>('/admin/cache/flush', {
        method: 'POST',
      });
      setMessage(`Cleared ${res.clearedEntries} cached documents.`);
      await load();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Cache flush failed.');
    }
  };

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <h2 style={{ margin: 0 }}>Cache &amp; Memory Performance</h2>
        <div className="row">
          <button type="button" className="btn" onClick={() => void load()}>
            Refresh
          </button>
          <button type="button" className="btn btn-danger" onClick={() => void handleFlush()}>
            Flush Clean Cache
          </button>
        </div>
      </div>

      {error && <div className="banner banner-err">{error}</div>}
      {message && <div className="banner banner-ok">{message}</div>}
      {memory?.restartRequired && (
        <div className="banner banner-warn">
          Configured target V8 heap ({memory.targetWorkerHeapMb} MB) exceeds current worker boot
          limit ({memory.workerHeapLimitMb} MB). Restart server/supervisor to expand V8 heap.
        </div>
      )}

      {memory && (
        <>
          <div className="grid-4" style={{ marginBottom: 18 }}>
            <div className="card">
              <div className="stat-label">Profile</div>
              <div className="stat-value">
                {memory.profile}
                {memory.userCapMb ? ` (${memory.userCapMb} MB)` : ''}
              </div>
            </div>
            <div className="card">
              <div className="stat-label">Hardware Ceiling</div>
              <div className="stat-value">{memory.hardwareCeilingMb} MB</div>
            </div>
            <div className="card">
              <div className="stat-label">Live Host Headroom</div>
              <div className="stat-value">{memory.availableHeadroomMb} MB</div>
            </div>
            <div className="card">
              <div className="stat-label">Effective Shared Cap</div>
              <div className="stat-value">{memory.effectiveCeilingMb} MB</div>
            </div>
          </div>

          <div className="grid-2">
            <div className="card">
              <h3>Live Process Usage</h3>
              <table>
                <tbody>
                  <tr>
                    <th>RSS</th>
                    <td>{memory.currentUsage.rssMb} MB</td>
                  </tr>
                  <tr>
                    <th>V8 Heap Used / Limit</th>
                    <td>
                      {memory.currentUsage.heapUsedMb} / {memory.workerHeapLimitMb} MB
                    </td>
                  </tr>
                  <tr>
                    <th>External / Buffers</th>
                    <td>
                      {memory.currentUsage.externalMb} MB / {memory.currentUsage.arrayBuffersMb} MB
                    </td>
                  </tr>
                  <tr>
                    <th>Watchdog Pressure</th>
                    <td>
                      <span
                        className={`badge ${memory.pressure.level === 'normal' ? 'badge-ok' : memory.pressure.level === 'soft' ? 'badge-warn' : 'badge-err'}`}
                      >
                        {memory.pressure.level} ({Math.round(memory.pressure.rssRatio * 100)}%)
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="card">
              <h3>Memory Partitions &amp; LRU Cache</h3>
              <table>
                <tbody>
                  <tr>
                    <th>Baseline &amp; Native Reserve</th>
                    <td>{memory.partitions.baselineMb} MB</td>
                  </tr>
                  <tr>
                    <th>Buffer LRU Target / Live</th>
                    <td>
                      {memory.partitions.cacheMb} MB /{' '}
                      {Math.round((metrics?.cache.currentBytes ?? 0) / (1024 * 1024))} MB (
                      {metrics?.cache.entryCount ?? 0} docs)
                    </td>
                  </tr>
                  <tr>
                    <th>Metadata Index Target / Live</th>
                    <td>
                      {memory.partitions.metadataMb} MB /{' '}
                      {Math.round(((metrics?.metadata?.index.bytes ?? 0) / (1024 * 1024)) * 100) /
                        100}{' '}
                      MB ({metrics?.metadata?.index.entries ?? 0} entries)
                    </td>
                  </tr>
                  <tr>
                    <th>Git Subprocess Reserve</th>
                    <td>{memory.partitions.gitReserveMb} MB</td>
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
