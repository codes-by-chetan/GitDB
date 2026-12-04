import { useState } from 'react';
import { adminFetch } from '../api/client.js';
import { IconRefresh, IconSearch, IconTerminal } from '../components/Icons.js';
import { LoadingSpinner, SkeletonRows } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';

interface LogEntryDto {
  ts: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export function LogsPage() {
  const { data, loading, refreshing, error, reload } = useAsyncResource<LogEntryDto[]>(
    async (signal) => {
      const res = await adminFetch<{ logs: LogEntryDto[] }>('/admin/logs', { signal });
      return res.logs.slice().reverse();
    },
    'logs',
    { fallbackError: 'Failed to load server logs.', clearOnScopeChange: false }
  );
  const logs = data ?? [];
  const [filter, setFilter] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [query, setQuery] = useState('');

  const filtered = logs.filter((entry) => {
    if (filter !== 'all' && entry.level !== filter) return false;
    if (query.trim() && !entry.message.toLowerCase().includes(query.trim().toLowerCase())) {
      return false;
    }
    return true;
  });

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Server Logs &amp; Security Stream</h2>
          <p className="page-desc">
            Secret-redacted operational audit log; raw PATs, API keys, and document payloads are
            never recorded.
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
              <span>Refresh Logs</span>
            </>
          )}
        </button>
      </div>

      {error && <div className="banner banner-err">{error}</div>}

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
          <div className="segmented">
            {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                className={`seg-btn ${filter === lvl ? 'active' : ''}`}
                onClick={() => setFilter(lvl)}
              >
                {lvl === 'all' ? `All (${logs.length})` : lvl.toUpperCase()}
              </button>
            ))}
          </div>

          <div style={{ position: 'relative', width: 320, maxWidth: '100%' }}>
            <IconSearch
              size={13}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              style={{ paddingLeft: 30 }}
              placeholder="Search redacted log events..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <div
          style={{
            background: '#06080b',
            border: '1px solid var(--border)',
            borderRadius: 10,
            overflow: 'hidden',
          }}
        >
          {loading && !data ? (
            <SkeletonRows rows={6} cols={3} label="Streaming redacted log entries..." />
          ) : filtered.length === 0 ? (
            <div className="empty-state">
              <IconTerminal size={22} style={{ marginBottom: 6, opacity: 0.5 }} />
              <div>No matching log entries found.</div>
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th style={{ width: 220 }}>Timestamp</th>
                  <th style={{ width: 90 }}>Level</th>
                  <th>Event Message</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item, idx) => (
                  <tr key={`${item.ts}_${idx}`}>
                    <td className="mono" style={{ color: 'var(--text-muted)' }}>
                      {item.ts}
                    </td>
                    <td>
                      <span
                        className={`badge ${item.level === 'error' ? 'badge-err' : item.level === 'warn' ? 'badge-warn' : 'badge-ok'}`}
                      >
                        {item.level}
                      </span>
                    </td>
                    <td className="mono">{item.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
